use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use axum::{
    extract::{
        State, WebSocketUpgrade,
        ws::{CloseFrame, Message, WebSocket},
    },
    http::StatusCode,
    response::{IntoResponse, Response},
};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;
use tokio::{
    sync::{OwnedSemaphorePermit, Semaphore, mpsc, oneshot},
    time::{Instant, interval_at, timeout},
};
use tokio_util::{sync::CancellationToken, task::TaskTracker};

const MAX_MESSAGE: usize = 128 * 1024;
const REGISTRATION_TIMEOUT: Duration = Duration::from_secs(10);
const WRITE_TIMEOUT: Duration = Duration::from_secs(10);
const HEARTBEAT: Duration = Duration::from_secs(20);
const DUPLICATE_PROBE_TIMEOUT: Duration = Duration::from_secs(3);
const MAX_HOSTS: usize = 128;
const MAX_CLIENTS: usize = 32;
const FORWARD_QUEUE: usize = 64;

enum ControlCommand {
    Message(Message),
    Probe(oneshot::Sender<bool>),
}

#[derive(Clone)]
pub struct Broker {
    registry: Arc<Mutex<Registry>>,
    token_digests: Arc<Vec<[u8; 32]>>,
    sockets: Arc<Semaphore>,
    shutdown: CancellationToken,
    pub tasks: TaskTracker,
}

#[derive(Default)]
struct Registry {
    hosts: HashMap<String, Arc<Host>>,
    pending: HashMap<String, Pending>,
}

struct Host {
    group: usize,
    environment: Option<Environment>,
    control: mpsc::Sender<ControlCommand>,
    clients: Arc<Semaphore>,
    cancelled: CancellationToken,
}

struct Pending {
    ticket_digest: [u8; 32],
    session: oneshot::Sender<LeasedSocket>,
}

struct LeasedSocket {
    socket: WebSocket,
    _permit: OwnedSemaphorePermit,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Environment {
    pub environment_id: String,
    pub label: String,
    pub peer_id: String,
}

impl Environment {
    fn valid(&self) -> bool {
        !self.environment_id.is_empty()
            && self.environment_id.len() <= 128
            && self
                .environment_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_:".contains(&b))
            && !self.label.is_empty()
            && self.label.len() <= 256
            && !self.label.chars().any(char::is_control)
            && (20..=128).contains(&self.peer_id.len())
            && self.peer_id.bytes().all(|b| b.is_ascii_alphanumeric())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredEnvironment {
    #[serde(flatten)]
    pub environment: Environment,
    pub route: String,
}

pub struct GatewayLease {
    pub socket: WebSocket,
    pub cancelled: CancellationToken,
    _socket_permit: OwnedSemaphorePermit,
    _client_permit: OwnedSemaphorePermit,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum Registration {
    Host {
        route: String,
        token: String,
        #[serde(default)]
        environment: Option<Environment>,
    },
    Client {
        route: String,
    },
    Session {
        id: String,
        ticket: String,
    },
}

impl Broker {
    pub fn with_tokens(
        tokens: &[String],
        shutdown: CancellationToken,
    ) -> Result<Self, &'static str> {
        if tokens.is_empty()
            || tokens.len() > 128
            || tokens
                .iter()
                .any(|token| !(32..=1024).contains(&token.len()))
        {
            return Err("Use a relay registration token of 32 to 1024 bytes.");
        }
        Ok(Self {
            registry: Arc::default(),
            token_digests: Arc::new(tokens.iter().map(|token| digest(token)).collect()),
            sockets: Arc::new(Semaphore::new(4096)),
            shutdown,
            tasks: TaskTracker::new(),
        })
    }

    pub fn group(&self, token: &str) -> Option<usize> {
        if token.len() > 1024 {
            return None;
        }
        let hash = digest(token);
        self.token_digests
            .iter()
            .position(|known| bool::from(known.ct_eq(&hash)))
    }

    pub fn owns_environment(&self, token: &str, environment_id: &str) -> bool {
        let Some(group) = self.group(token) else {
            return false;
        };
        self.registry.lock().unwrap().hosts.values().any(|host| {
            host.group == group
                && host
                    .environment
                    .as_ref()
                    .is_some_and(|env| env.environment_id == environment_id)
        })
    }

    pub fn discover(&self, token: &str) -> Option<Vec<DiscoveredEnvironment>> {
        let group = self.group(token)?;
        let mut result: Vec<_> = self
            .registry
            .lock()
            .unwrap()
            .hosts
            .iter()
            .filter(|(_, host)| host.group == group)
            .filter_map(|(route, host)| {
                host.environment
                    .clone()
                    .map(|environment| DiscoveredEnvironment {
                        environment,
                        route: route.clone(),
                    })
            })
            .collect();
        result.sort_by(|a, b| {
            a.environment
                .environment_id
                .cmp(&b.environment.environment_id)
        });
        Some(result)
    }

    pub async fn open_gateway(&self, environment_id: &str) -> Result<GatewayLease, StatusCode> {
        let host = self
            .registry
            .lock()
            .unwrap()
            .hosts
            .values()
            .find(|host| {
                host.environment
                    .as_ref()
                    .is_some_and(|env| env.environment_id == environment_id)
            })
            .cloned()
            .ok_or(StatusCode::NOT_FOUND)?;
        let permit = host
            .clients
            .clone()
            .try_acquire_owned()
            .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
        let id = random_id();
        let ticket = random_id();
        let (session, receiver) = oneshot::channel();
        self.registry.lock().unwrap().pending.insert(
            id.clone(),
            Pending {
                ticket_digest: digest(&ticket),
                session,
            },
        );
        let _guard = PendingGuard {
            broker: self.clone(),
            id: id.clone(),
        };
        host.control
            .try_send(ControlCommand::Message(Message::Text(
                serde_json::json!({"type":"gateway","id":id,"ticket":ticket})
                    .to_string()
                    .into(),
            )))
            .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
        let mut connected = tokio::select! {
            _ = host.cancelled.cancelled() => return Err(StatusCode::BAD_GATEWAY),
            result = timeout(REGISTRATION_TIMEOUT, receiver) => result.map_err(|_| StatusCode::GATEWAY_TIMEOUT)?.map_err(|_| StatusCode::BAD_GATEWAY)?,
        };
        send(&mut connected.socket, ready())
            .await
            .map_err(|_| StatusCode::BAD_GATEWAY)?;
        Ok(GatewayLease {
            socket: connected.socket,
            cancelled: host.cancelled.clone(),
            _socket_permit: connected._permit,
            _client_permit: permit,
        })
    }

    async fn register(&self, mut socket: LeasedSocket) {
        let registration = tokio::select! {
            _ = self.shutdown.cancelled() => return,
            result = timeout(REGISTRATION_TIMEOUT, async {
                loop {
                    match socket.socket.recv().await {
                        Some(Ok(Message::Text(text))) if text.len() <= 2048 => {
                            return serde_json::from_str::<Registration>(&text).ok();
                        }
                        Some(Ok(Message::Ping(bytes))) => send(&mut socket.socket, Message::Pong(bytes)).await.ok()?,
                        Some(Ok(Message::Pong(_))) => {},
                        _ => return None,
                    }
                }
            }) => result.ok().flatten(),
        };
        match registration {
            Some(Registration::Host {
                route,
                token,
                environment,
            }) => self.host(socket, route, token, environment).await,
            Some(Registration::Client { route }) => self.client(socket, route).await,
            Some(Registration::Session { id, ticket }) => {
                let pending = {
                    let mut registry = self.registry.lock().unwrap();
                    if registry.pending.get(&id).is_some_and(|entry| {
                        bool::from(entry.ticket_digest.ct_eq(&digest(&ticket)))
                    }) {
                        registry.pending.remove(&id)
                    } else {
                        None
                    }
                };
                if let Some(pending) = pending {
                    // Move the complete socket so buffered frames survive the session handoff.
                    let _ = pending.session.send(socket);
                } else {
                    close(&mut socket.socket, 1008).await;
                }
            }
            None => close(&mut socket.socket, 1008).await,
        }
    }

    async fn host(
        &self,
        mut socket: LeasedSocket,
        route: String,
        token: String,
        environment: Option<Environment>,
    ) {
        let group = self.group(&token);
        if group.is_none()
            || environment.as_ref().is_some_and(|env| !env.valid())
            || route.len() != 32
            || !route
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            close(&mut socket.socket, 1008).await;
            return;
        }
        let group = group.expect("authenticated group");
        let (control, mut commands) = mpsc::channel(MAX_CLIENTS + 4);
        let host = Arc::new(Host {
            group,
            environment: environment.clone(),
            control,
            clients: Arc::new(Semaphore::new(MAX_CLIENTS)),
            cancelled: self.shutdown.child_token(),
        });
        let accepted = loop {
            let conflicts: Vec<(String, Arc<Host>)> = {
                let mut registry = self.registry.lock().unwrap();
                let mut matching = Vec::new();
                for (existing_route, other) in &registry.hosts {
                    let same_route = existing_route == &route;
                    let same_env = other
                        .environment
                        .as_ref()
                        .zip(host.environment.as_ref())
                        .is_some_and(|(a, b)| a.environment_id == b.environment_id);
                    if same_route || same_env {
                        matching.push((existing_route.clone(), other.clone()));
                    }
                }
                if matching.is_empty() {
                    if registry.hosts.len() >= MAX_HOSTS {
                        break false;
                    }
                    registry.hosts.insert(route.clone(), host.clone());
                    break true;
                }
                matching
            };
            // Only probe/evict stale connections belonging to the same token group.
            if conflicts.iter().any(|(_, other)| other.group != group) {
                break false;
            }
            let mut any_alive = false;
            for (existing_route, other) in conflicts {
                if probe_host(&other).await {
                    any_alive = true;
                    break;
                }
                eprintln!(
                    "Evicting unresponsive relay host route={} env={}",
                    &existing_route[..8],
                    other
                        .environment
                        .as_ref()
                        .map_or("-", |e| e.environment_id.as_str())
                );
                other.cancelled.cancel();
                let mut registry = self.registry.lock().unwrap();
                if registry
                    .hosts
                    .get(&existing_route)
                    .is_some_and(|current| Arc::ptr_eq(current, &other))
                {
                    registry.hosts.remove(&existing_route);
                }
            }
            if any_alive {
                break false;
            }
        };
        if !accepted {
            close(&mut socket.socket, 1008).await;
            return;
        }
        let env_label = environment
            .as_ref()
            .map_or("-", |e| e.environment_id.as_str());
        eprintln!("Relay host connected route={} env={env_label}", &route[..8]);
        let _guard = HostGuard {
            broker: self.clone(),
            route: route.clone(),
            host: host.clone(),
        };
        if send(&mut socket.socket, ready()).await.is_err() {
            return;
        }
        let mut heartbeat = interval_at(Instant::now() + HEARTBEAT, HEARTBEAT);
        let mut alive = true;
        let mut pending_probes: Vec<oneshot::Sender<bool>> = Vec::new();
        loop {
            tokio::select! {
                _ = host.cancelled.cancelled() => break,
                command = commands.recv() => match command {
                    Some(ControlCommand::Message(message)) => if send(&mut socket.socket, message).await.is_err() { break; },
                    Some(ControlCommand::Probe(reply)) => {
                        pending_probes.push(reply);
                        if send(&mut socket.socket, Message::Ping(b"t3-probe".to_vec().into())).await.is_err() {
                            break;
                        }
                    }
                    None => break,
                },
                message = socket.socket.recv() => {
                    if !control_message(&mut socket.socket, message, &mut alive).await {
                        break;
                    }
                    if alive && !pending_probes.is_empty() {
                        for reply in pending_probes.drain(..) {
                            let _ = reply.send(true);
                        }
                    }
                },
                _ = heartbeat.tick() => if !ping(&mut socket.socket, &mut alive).await { break; },
            }
        }
        for reply in pending_probes {
            let _ = reply.send(false);
        }
        eprintln!(
            "Relay host disconnected route={} env={env_label}",
            &route[..8]
        );
        close(&mut socket.socket, 1012).await;
    }

    async fn client(&self, mut client: LeasedSocket, route: String) {
        let host = self.registry.lock().unwrap().hosts.get(&route).cloned();
        let Some(host) = host else {
            close(&mut client.socket, 1008).await;
            return;
        };
        let Ok(_client_permit) = host.clients.clone().try_acquire_owned() else {
            close(&mut client.socket, 1008).await;
            return;
        };
        let id = random_id();
        let ticket = random_id();
        let (session, mut receiver) = oneshot::channel();
        self.registry.lock().unwrap().pending.insert(
            id.clone(),
            Pending {
                ticket_digest: digest(&ticket),
                session,
            },
        );
        let guard = PendingGuard {
            broker: self.clone(),
            id: id.clone(),
        };
        let notification =
            serde_json::json!({ "type": "session", "id": id, "ticket": ticket }).to_string();
        if host
            .control
            .try_send(ControlCommand::Message(Message::Text(notification.into())))
            .is_err()
        {
            close(&mut client.socket, 1013).await;
            return;
        }
        let deadline = tokio::time::sleep(REGISTRATION_TIMEOUT);
        tokio::pin!(deadline);
        let mut alive = true;
        let mut session = loop {
            tokio::select! {
                _ = host.cancelled.cancelled() => { close(&mut client.socket, 1012).await; return; },
                _ = &mut deadline => { close(&mut client.socket, 1013).await; return; },
                result = &mut receiver => match result { Ok(socket) => break socket, Err(_) => return },
                message = client.socket.recv() => if !control_message(&mut client.socket, message, &mut alive).await { return; },
            }
        };
        drop(guard);
        if send(&mut session.socket, ready()).await.is_err()
            || send(&mut client.socket, ready()).await.is_err()
        {
            return;
        }
        // Full-duplex forwarding so backpressure in one direction never stalls the other.
        let (client_sink, client_stream) = client.socket.split();
        let (session_sink, session_stream) = session.socket.split();
        let (client_tx, client_rx) = mpsc::channel::<Message>(FORWARD_QUEUE);
        let (session_tx, session_rx) = mpsc::channel::<Message>(FORWARD_QUEUE);
        let done = host.cancelled.child_token();
        let client_alive = Arc::new(AtomicBool::new(true));
        let session_alive = Arc::new(AtomicBool::new(true));

        let client_writer =
            run_writer(client_sink, client_rx, done.clone(), host.cancelled.clone());
        let session_writer = run_writer(
            session_sink,
            session_rx,
            done.clone(),
            host.cancelled.clone(),
        );
        let client_reader = run_reader(
            client_stream,
            client_tx.clone(),
            session_tx.clone(),
            client_alive.clone(),
            done.clone(),
        );
        let session_reader = run_reader(
            session_stream,
            session_tx.clone(),
            client_tx.clone(),
            session_alive.clone(),
            done.clone(),
        );
        let heartbeater = async {
            let mut heartbeat = interval_at(Instant::now() + HEARTBEAT, HEARTBEAT);
            loop {
                tokio::select! {
                    _ = done.cancelled() => break,
                    _ = heartbeat.tick() => {
                        if !client_alive.swap(false, Ordering::Relaxed)
                            || !session_alive.swap(false, Ordering::Relaxed)
                        {
                            done.cancel();
                            break;
                        }
                        if client_tx.try_send(Message::Ping(Default::default())).is_err()
                            || session_tx.try_send(Message::Ping(Default::default())).is_err()
                        {
                            done.cancel();
                            break;
                        }
                    }
                }
            }
        };

        let (_, _, client_close, session_close, ()) = tokio::join!(
            client_writer,
            session_writer,
            client_reader,
            session_reader,
            heartbeater
        );
        let _ = (client_close, session_close);
    }
}

struct HostGuard {
    broker: Broker,
    route: String,
    host: Arc<Host>,
}
impl Drop for HostGuard {
    fn drop(&mut self) {
        self.host.cancelled.cancel();
        let mut registry = self.broker.registry.lock().unwrap();
        if registry
            .hosts
            .get(&self.route)
            .is_some_and(|current| Arc::ptr_eq(current, &self.host))
        {
            registry.hosts.remove(&self.route);
        }
    }
}

struct PendingGuard {
    broker: Broker,
    id: String,
}
impl Drop for PendingGuard {
    fn drop(&mut self) {
        self.broker
            .registry
            .lock()
            .unwrap()
            .pending
            .remove(&self.id);
    }
}

pub async fn upgrade(State(broker): State<Broker>, ws: WebSocketUpgrade) -> Response {
    let Ok(permit) = broker.sockets.clone().try_acquire_owned() else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    if broker.shutdown.is_cancelled() {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    ws.max_message_size(MAX_MESSAGE)
        .max_frame_size(MAX_MESSAGE)
        .write_buffer_size(16 * 1024)
        .max_write_buffer_size(MAX_MESSAGE * 2)
        .on_upgrade(move |socket| async move {
            let task_broker = broker.clone();
            broker.tasks.spawn(async move {
                task_broker
                    .register(LeasedSocket {
                        socket,
                        _permit: permit,
                    })
                    .await;
            });
        })
}

fn digest(value: &str) -> [u8; 32] {
    Sha256::digest(value.as_bytes()).into()
}
fn random_id() -> String {
    rand::random::<[u8; 32]>()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
fn ready() -> Message {
    Message::Text(r#"{"type":"ready"}"#.into())
}

async fn send(socket: &mut WebSocket, message: Message) -> Result<(), ()> {
    timeout(WRITE_TIMEOUT, socket.send(message))
        .await
        .map_err(|_| ())?
        .map_err(|_| ())
}

async fn close(socket: &mut WebSocket, code: u16) {
    let _ = send(
        socket,
        Message::Close(Some(CloseFrame {
            code,
            reason: "Relay connection closed".into(),
        })),
    )
    .await;
}

async fn ping(socket: &mut WebSocket, alive: &mut bool) -> bool {
    if !*alive {
        return false;
    }
    *alive = false;
    send(socket, Message::Ping(Default::default()))
        .await
        .is_ok()
}

async fn control_message(
    socket: &mut WebSocket,
    message: Option<Result<Message, axum::Error>>,
    alive: &mut bool,
) -> bool {
    match message {
        Some(Ok(Message::Pong(_))) => {
            *alive = true;
            true
        }
        Some(Ok(Message::Ping(bytes))) => send(socket, Message::Pong(bytes)).await.is_ok(),
        Some(Ok(Message::Binary(_) | Message::Text(_))) => {
            close(socket, 1008).await;
            false
        }
        _ => false,
    }
}

async fn probe_host(host: &Host) -> bool {
    let (tx, rx) = oneshot::channel();
    if host.control.try_send(ControlCommand::Probe(tx)).is_err() {
        return false;
    }
    tokio::select! {
        _ = host.cancelled.cancelled() => false,
        res = timeout(DUPLICATE_PROBE_TIMEOUT, rx) => matches!(res, Ok(Ok(true))),
    }
}

async fn run_reader(
    mut stream: futures_util::stream::SplitStream<WebSocket>,
    self_tx: mpsc::Sender<Message>,
    peer_tx: mpsc::Sender<Message>,
    alive: Arc<AtomicBool>,
    done: CancellationToken,
) {
    loop {
        let message = tokio::select! {
            _ = done.cancelled() => break,
            msg = stream.next() => msg,
        };
        match message {
            Some(Ok(Message::Binary(bytes))) => {
                let sent = tokio::select! {
                    _ = done.cancelled() => false,
                    res = peer_tx.send(Message::Binary(bytes)) => res.is_ok(),
                };
                if !sent {
                    done.cancel();
                    break;
                }
            }
            Some(Ok(Message::Pong(_))) => {
                alive.store(true, Ordering::Relaxed);
            }
            Some(Ok(Message::Ping(bytes))) => {
                if self_tx.try_send(Message::Pong(bytes)).is_err() {
                    done.cancel();
                    break;
                }
            }
            Some(Ok(Message::Text(_))) => {
                let _ = self_tx.try_send(Message::Close(Some(CloseFrame {
                    code: 1008,
                    reason: "Relay connection closed".into(),
                })));
                done.cancel();
                break;
            }
            _ => {
                done.cancel();
                break;
            }
        }
    }
}

async fn run_writer(
    mut sink: futures_util::stream::SplitSink<WebSocket, Message>,
    mut rx: mpsc::Receiver<Message>,
    done: CancellationToken,
    host_cancelled: CancellationToken,
) {
    let mut sent_close = false;
    loop {
        let first = tokio::select! {
            _ = done.cancelled() => break,
            msg = rx.recv() => msg,
        };
        let Some(first) = first else {
            break;
        };
        if matches!(first, Message::Close(_)) {
            sent_close = true;
        }
        if timeout(WRITE_TIMEOUT, sink.feed(first))
            .await
            .ok()
            .and_then(Result::ok)
            .is_none()
        {
            done.cancel();
            return;
        }
        // Batch any already-queued frames into one flush to reduce syscalls under load.
        let mut batched = 0usize;
        while batched < 16 {
            match rx.try_recv() {
                Ok(msg) => {
                    if matches!(msg, Message::Close(_)) {
                        sent_close = true;
                    }
                    if timeout(WRITE_TIMEOUT, sink.feed(msg))
                        .await
                        .ok()
                        .and_then(Result::ok)
                        .is_none()
                    {
                        done.cancel();
                        return;
                    }
                    batched += 1;
                }
                Err(_) => break,
            }
        }
        if timeout(WRITE_TIMEOUT, sink.flush())
            .await
            .ok()
            .and_then(Result::ok)
            .is_none()
        {
            done.cancel();
            return;
        }
        if sent_close {
            return;
        }
    }
    // Drain an explicit Close frame (e.g. 1008 protocol violation) if queued right before cancel.
    while let Ok(msg) = rx.try_recv() {
        if matches!(msg, Message::Close(_)) {
            let _ = timeout(WRITE_TIMEOUT, sink.send(msg)).await;
            return;
        }
    }
    let code = if host_cancelled.is_cancelled() {
        1012
    } else {
        1000
    };
    let _ = timeout(
        WRITE_TIMEOUT,
        sink.send(Message::Close(Some(CloseFrame {
            code,
            reason: "Relay connection closed".into(),
        }))),
    )
    .await;
}

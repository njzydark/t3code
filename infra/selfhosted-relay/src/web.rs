use std::path::{Component, Path, PathBuf};

use axum::{
    Extension,
    body::Body,
    extract::Request,
    http::{Method, StatusCode, Uri, header},
    middleware::Next,
    response::{IntoResponse, Response},
};
use tokio_util::io::ReaderStream;

pub async fn security_headers(request: Request, next: Next) -> Response {
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    headers
        .entry(header::CACHE_CONTROL)
        .or_insert("no-store".parse().unwrap());
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse().unwrap());
    headers.insert(header::REFERRER_POLICY, "no-referrer".parse().unwrap());
    headers.insert(header::X_FRAME_OPTIONS, "DENY".parse().unwrap());
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        "frame-ancestors 'none'; base-uri 'self'".parse().unwrap(),
    );
    response
}

pub async fn serve(
    Extension(root): Extension<Option<PathBuf>>,
    method: Method,
    uri: Uri,
) -> Response {
    match serve_file(root.as_deref(), method, uri).await {
        Ok(response) => response,
        Err(status) => status.into_response(),
    }
}

async fn serve_file(root: Option<&Path>, method: Method, uri: Uri) -> Result<Response, StatusCode> {
    let root = root.ok_or(StatusCode::NOT_FOUND)?;
    if method != Method::GET && method != Method::HEAD {
        return Err(StatusCode::NOT_FOUND);
    }
    let path = percent_encoding::percent_decode_str(uri.path())
        .decode_utf8()
        .map_err(|_| StatusCode::BAD_REQUEST)?;
    if path.contains(['\0', '\\']) {
        return Err(StatusCode::BAD_REQUEST);
    }
    let relative = Path::new(path.trim_start_matches('/'));
    if relative
        .components()
        .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err(StatusCode::BAD_REQUEST);
    }
    if relative.extension().is_some_and(|ext| ext == "map") {
        return Err(StatusCode::NOT_FOUND);
    }
    let candidate = root.join(relative);
    let (file_path, file, metadata) = match open_regular_under_root(root, &candidate).await {
        Some(found) => found,
        None if relative.extension().is_none() => {
            open_regular_under_root(root, &root.join("index.html"))
                .await
                .ok_or(StatusCode::NOT_FOUND)?
        }
        None => return Err(StatusCode::NOT_FOUND),
    };
    let mime = mime_guess::from_path(&file_path).first_or_octet_stream();
    let body = if method == Method::HEAD {
        Body::empty()
    } else {
        Body::from_stream(ReaderStream::new(file))
    };
    Ok(Response::builder()
        .header(header::CONTENT_TYPE, mime.as_ref())
        .header(header::CONTENT_LENGTH, metadata.len())
        .header(
            header::CACHE_CONTROL,
            if path.starts_with("/assets/") {
                "public, max-age=31536000, immutable"
            } else {
                "no-store"
            },
        )
        .body(body)
        .unwrap())
}

async fn open_regular_under_root(
    root: &Path,
    candidate: &Path,
) -> Option<(PathBuf, tokio::fs::File, std::fs::Metadata)> {
    let file_path = tokio::fs::canonicalize(candidate).await.ok()?;
    if !file_path.starts_with(root) {
        return None;
    }
    let file = tokio::fs::File::open(&file_path).await.ok()?;
    let metadata = file.metadata().await.ok()?;
    if !metadata.is_file() {
        return None;
    }
    Some((file_path, file, metadata))
}

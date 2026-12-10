#!/usr/bin/env python3
"""Resolve macOS/iOS Actions runner with automatic fallback to GitHub-hosted macos-26."""

from __future__ import annotations

import json
import os
from pathlib import Path
import sys
import urllib.error
import urllib.request


DEFAULT_FALLBACK_RUNNER = "macos-26"
VALID_MODES = ("auto", "self-hosted", "github")


def self_hosted_labels(required_label: str) -> list[str]:
    labels = ["self-hosted", "macOS", "ARM64"]
    if required_label and required_label.lower() not in {label.lower() for label in labels}:
        labels.append(required_label)
    return labels


def find_matching_online_runners(runners: list[dict], required_labels: list[str]) -> list[str]:
    needed = {label.lower() for label in required_labels}
    matched = []
    for runner in runners:
        if str(runner.get("status", "")).lower() != "online":
            continue
        labels = {str(item.get("name", "")).lower() for item in runner.get("labels", [])}
        if needed.issubset(labels):
            matched.append(str(runner.get("name", "unknown")))
    return matched


def fetch_repository_runners(api_url: str, repository: str, token: str) -> list[dict]:
    url = f"{api_url.rstrip('/')}/repos/{repository}/actions/runners?per_page=100"
    headers = {
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "t3code-fork-runner-resolver",
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"
    request = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(request, timeout=10) as response:
        payload = json.loads(response.read().decode("utf-8"))
    runners = payload.get("runners")
    if not isinstance(runners, list):
        raise ValueError("Unexpected runners API response")
    return runners


def resolve_macos_runner(
    mode: str,
    required_label: str,
    *,
    repository: str = "",
    token: str = "",
    api_url: str = "https://api.github.com",
    fallback_runner: str = DEFAULT_FALLBACK_RUNNER,
    fetcher=fetch_repository_runners,
) -> tuple[str | list[str], str, str | None]:
    normalized = (mode or "auto").strip().lower()
    if normalized not in VALID_MODES:
        raise ValueError(f"Unsupported macos_runner mode: {mode!r} (expected one of {', '.join(VALID_MODES)})")

    labels = self_hosted_labels(required_label)
    if normalized == "github":
        return fallback_runner, f"Forced GitHub-hosted runner `{fallback_runner}` (`macos_runner=github`).", None
    if normalized == "self-hosted":
        return labels, f"Forced self-hosted runner `{json.dumps(labels)}` (`macos_runner=self-hosted`).", None

    if not repository:
        return (
            fallback_runner,
            f"Repository unavailable for runner discovery; falling back to `{fallback_runner}`.",
            "GITHUB_REPOSITORY is not set; falling back to GitHub-hosted macOS runner.",
        )

    try:
        runners = fetcher(api_url, repository, token)
    except urllib.error.HTTPError as error:
        warning = (
            f"Could not query repository self-hosted runners (HTTP {error.code}). "
            "Configure repository secret RUNNER_DISCOVERY_TOKEN (fine-grained PAT with Administration: Read) "
            f"for automatic self-hosted detection, or set macos_runner=self-hosted. Falling back to {fallback_runner}."
        )
        return fallback_runner, f"Runner discovery returned HTTP {error.code}; fell back to `{fallback_runner}`.", warning
    except (urllib.error.URLError, TimeoutError, ValueError, OSError) as error:
        warning = (
            f"Could not query repository self-hosted runners ({error}). Falling back to {fallback_runner}."
        )
        return fallback_runner, f"Runner discovery failed ({error}); fell back to `{fallback_runner}`.", warning

    matched = find_matching_online_runners(runners, labels)
    if matched:
        names = ", ".join(matched)
        return (
            labels,
            f"Selected online self-hosted runner ({names}) matching `{json.dumps(labels)}`.",
            None,
        )
    return (
        fallback_runner,
        f"No online self-hosted runner matched `{json.dumps(labels)}`; automatically fell back to `{fallback_runner}`.",
        None,
    )


def main():
    if len(sys.argv) < 3:
        sys.exit("Usage: resolve-macos-runner.py <mode> <output_name:required_label> [...]")
    mode = sys.argv[1]
    specs = sys.argv[2:]
    repository = os.environ.get("GITHUB_REPOSITORY", "")
    token = os.environ.get("RUNNER_DISCOVERY_TOKEN", "").strip() or os.environ.get("GITHUB_TOKEN", "").strip()
    api_url = os.environ.get("GITHUB_API_URL", "https://api.github.com")
    fallback = os.environ.get("FORK_MACOS_FALLBACK_RUNNER", DEFAULT_FALLBACK_RUNNER)

    cached_fetch = None
    cached_error = None

    def cached_fetcher(url: str, repo: str, tok: str) -> list[dict]:
        nonlocal cached_fetch, cached_error
        if cached_error is not None:
            raise cached_error
        if cached_fetch is None:
            try:
                cached_fetch = fetch_repository_runners(url, repo, tok)
            except Exception as exc:
                cached_error = exc
                raise
        return cached_fetch

    outputs = []
    summary_lines = ["### macOS / iOS runner selection", ""]
    warned = False
    for spec in specs:
        if ":" not in spec:
            raise ValueError(f"Expected <output_name>:<required_label>, got {spec!r}")
        output_name, required_label = spec.split(":", 1)
        runner, message, warning = resolve_macos_runner(
            mode,
            required_label,
            repository=repository,
            token=token,
            api_url=api_url,
            fallback_runner=fallback,
            fetcher=cached_fetcher,
        )
        encoded = json.dumps(runner)
        outputs.append(f"{output_name}={encoded}\n")
        summary_lines.append(f"- `{output_name}`: {message}")
        print(f"[{output_name}] {message}")
        if warning and not warned:
            print(f"::warning::{warning}")
            warned = True

    github_output = os.environ.get("GITHUB_OUTPUT")
    if github_output:
        with Path(github_output).open("a", encoding="utf-8") as stream:
            stream.writelines(outputs)

    github_summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if github_summary:
        with Path(github_summary).open("a", encoding="utf-8") as stream:
            stream.write("\n".join(summary_lines) + "\n\n")


if __name__ == "__main__":
    try:
        main()
    except ValueError as error:
        sys.exit(f"Runner resolution failed: {error}")

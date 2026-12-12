#!/usr/bin/env bash
set -euo pipefail

version=$1
if [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "::error::Expected an app version in major.minor.patch format."
  exit 1
fi
if ! sha=$(git rev-parse --verify -q "refs/tags/v$version^{commit}"); then
  echo "Skipping publication until v$version is tagged."
  exit 0
fi

# Only a successful tag push can take the SHA shortcut.
if [[ "$sha" != "${PUBLISHED_SHA:-}" ]]; then
  runs=$(gh api --method GET "repos/$GITHUB_REPOSITORY/actions/workflows/docker-publish.yml/runs" \
    -f event=push -f status=success -f head_sha="$sha" --jq '.total_count')
  if [[ ! "$runs" =~ ^[0-9]+$ ]]; then
    echo "::error::Docker Publish lookup returned an invalid run count."
    exit 1
  fi
  if [[ "$runs" == 0 ]]; then
    # head_branch alone cannot distinguish a tag from a branch with the same
    # name. Docker Publish records github.ref in the run's display title.
    titles=$(gh api --method GET "repos/$GITHUB_REPOSITORY/actions/workflows/docker-publish.yml/runs" \
      -f event=workflow_dispatch -f status=success -f head_sha="$sha" --paginate --jq '.workflow_runs[].display_title')
    if ! grep -Fxq "Docker Publish refs/tags/v$version" <<< "$titles"; then
      echo "Skipping publication until Docker Publish succeeds for v$version."
      exit 0
    fi
  fi
fi
echo "published=true" >> "$GITHUB_OUTPUT"

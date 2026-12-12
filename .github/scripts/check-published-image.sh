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

# A successful Docker completion already proves publication for its own commit.
if [[ "$sha" != "${PUBLISHED_SHA:-}" ]]; then
  runs=$(gh api --method GET "repos/$GITHUB_REPOSITORY/actions/workflows/docker-publish.yml/runs" \
    -f event=push -f status=success -f head_sha="$sha" --jq '.total_count')
  if [[ ! "$runs" =~ ^[0-9]+$ ]]; then
    echo "::error::Docker Publish lookup returned an invalid run count."
    exit 1
  fi
  if [[ "$runs" == 0 ]]; then
    echo "Skipping publication until Docker Publish succeeds for v$version."
    exit 0
  fi
fi
echo "published=true" >> "$GITHUB_OUTPUT"

# Publish to npm

Once the version PR is merged into `main`, **a repository administrator triggers the release by pushing a tag** in the form `v<version>-<first 7 characters of the commit SHA>` (for example, `v1.0.2-abc1234`).

```mermaid
sequenceDiagram
    actor U as Tag creator
    participant G as GitHub
    participant A as GitHub Actions
    participant N as npm

    U->>U: Create the tag locally on the release commit
    U->>G: git push origin refs/tags/$tag
    alt User lacks the repository admin role
        G-->>U: Reject the push
    else Repository administrator
        G->>A: Accept the tag and start publish.yml
        A->>A: Check version, short SHA and main ancestry
        A->>A: Build, test and pack after tag checks pass
        alt Tag checks, build or tests fail
            A-->>U: Stop before publishing
        else All checks pass
            A->>N: Publish the tested tarball via npm-release (OIDC)
            A->>N: Read latest and tarball integrity
            N-->>A: Return version and SHA-512
            A-->>U: Report whether both match the build
        end
    end
```

From a clean checkout of the commit you intend to release, run the following commands.

```bash
version=$(node -p "require('./package.json').version")
commit=$(git rev-parse HEAD)
tag="v${version}-${commit:0:7}"
git tag "$tag" "$commit" && git push origin "refs/tags/$tag"
```

The `publish.yml` workflow validates the tag, builds and tests the SDK, then publishes the tested tarball. Check the Actions run to confirm that npm's `latest` points to the expected version and the published tarball matches the build. If post-publish verification fails, rerun the original workflow run.

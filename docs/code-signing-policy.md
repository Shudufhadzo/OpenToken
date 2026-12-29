# Code signing policy

OpenToken publishes Windows releases on [GitHub](https://github.com/Shudufhadzo/OpenToken/releases). Release notes identify the signing status and include a SHA-256 checksum. Version 0.8.0 is unsigned. A local test certificate does not establish the publisher's identity for public downloads.

## Proposed SignPath Foundation signing

The project is preparing an application. SignPath has not approved OpenToken or issued a public signature for it. The following attribution applies only to releases signed through that program after approval.

> Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

The repository owner [@Shudufhadzo](https://github.com/Shudufhadzo) is the maintainer, committer and reviewer responsible for the proposed workflow. The owner is also the designated signing approver. Contributions from other authors require maintainer review. Anyone with signing responsibilities must use multi-factor authentication on GitHub and SignPath.

The [manual Windows workflow](../.github/workflows/windows.yml) builds from the public source on GitHub-hosted Windows runners. The approver checks the source commit, build scripts, version, test results and installer before approving each signing request. The workflow checks the returned installer's Windows signature, publisher certificate, timestamp and checksum. Signing the installer alone does not sign the files inside it. Publication is a separate step.

See the [privacy policy](privacy.md), [SignPath build guide](signpath-build.md) and [local signing guide](signing.md). Report unexpected signatures or mismatched hashes through [the project issue tracker](https://github.com/Shudufhadzo/OpenToken/issues). Include only the release version, filename and checksum. Leave out account information and local logs.

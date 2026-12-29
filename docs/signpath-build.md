# Build the Windows installer with GitHub Actions

The [Windows installer workflow](../.github/workflows/windows.yml) runs on manual dispatch from `main` in `Shudufhadzo/OpenToken`. Its default run builds an unsigned installer for review. Signing is optional and requires an approved [SignPath Foundation project](https://signpath.org/apply.html). Neither path publishes a GitHub release or pushes a tag.

## Build for review

After the workflow reaches `main`, open **Actions → Windows installer → Run workflow**, choose `main` and leave the signing box clear. GitHub’s [Windows Server 2025 runner](https://github.com/actions/runner-images/blob/main/images/windows/Windows2025-Readme.md) includes Inno Setup. The job installs the locked npm dependencies, restores the Windows project, runs the Node tests and calls `node scripts/tray.mjs --installer`.

The `windows-unsigned-<attempt>` artifact contains just `OpenToken-Setup-<version>-x64.exe` in a ZIP. Compare the **extracted EXE** with the SHA-256 in the run summary. The ZIP has a different digest. GitHub retains the artifacts for seven days, subject to repository limits.

## Configure production signing after approval

1. Have the [GitHub.com trusted build system](https://docs.signpath.io/trusted-build-systems/github) linked to the SignPath project. Restrict signing to this repository, workflow and `main` and require approval by a project maintainer. Use a submitter token scoped to that signing policy.
2. Configure the [SignPath artifact](https://docs.signpath.io/artifact-configuration/syntax) for the ZIP uploaded by GitHub. Apply the [Foundation metadata requirements](https://signpath.org/terms) to the installer. The workflow submits the package version as a string and checks the product name and version both before submission and after signing. Confirm the restrictions against the actual installer with the Foundation. The workflow expects a timestamped Authenticode signature.

   ```xml
   <artifact-configuration xmlns="http://signpath.io/artifact-configuration/v1">
     <parameters>
       <parameter name="version" required="true"/>
     </parameters>
     <zip-file>
       <pe-file path="OpenToken-Setup-${version}-x64.exe"
                product-name="OpenToken" product-version="${version}">
         <authenticode-sign/>
       </pe-file>
     </zip-file>
   </artifact-configuration>
   ```

3. Protect `main` and create the GitHub environment `signpath-production`. Limit deployments to the `main` branch and require approval before the signing job can start. Keep the signing credential in that environment. Set the following values from the approved SignPath configuration.

   | Environment setting | Value |
   | --- | --- |
   | Secret `SIGNPATH_API_TOKEN` | Submitter token |
   | Variable `SIGNPATH_ORGANIZATION_ID` | Organization ID |
   | Variable `SIGNPATH_PROJECT_SLUG` | Project slug |
   | Variable `SIGNPATH_SIGNING_POLICY_SLUG` | Approved release policy slug |
   | Variable `SIGNPATH_ARTIFACT_CONFIGURATION_SLUG` | Slug for this ZIP configuration |
   | Variable `SIGNPATH_CERT_SHA256` | SHA-256 fingerprint of the approved leaf signing certificate, 64 hex characters without spaces or colons |

   Obtain the public certificate fingerprint from a trusted SignPath source and verify it again when the certificate rotates. This value differs from the EXE checksum and the Windows SHA-1 certificate thumbprint. Never upload a private key or use a local test certificate here.

## Request and verify a signature

Run the workflow again with signing selected. Check the commit, build output and unsigned digest before approving the environment. The signing job runs on a clean hosted runner, receives the build artifact ID and package version, and calls the [official SignPath action](https://github.com/SignPath/github-action-submit-signing-request) without checking out or running project code.

Review the signing request in SignPath. The job waits up to 20 minutes. After a timeout, check the existing request before retrying to avoid duplicate submissions. A missing configuration, invalid signature, absent timestamp or unexpected certificate fails the job. Only a successful verification produces `windows-signed-<attempt>` with the signed EXE and its new `.sha256` file.

**Signing coverage** is limited to the outer installer. A [PE signing rule](https://docs.signpath.io/artifact-configuration/reference) on the finished Inno Setup file leaves the embedded application and uninstaller unchanged. Signing those files requires separate signing before or during packaging. The [Windows certificate build](signing.md) supports that path. Before distribution, check the publisher and checksum, then test installation, upgrade, native UI and removal on Windows. The hosted build omits the interactive desktop checks.

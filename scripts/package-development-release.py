"""Package the preparation release or a local pilot checkout for Cloud Build."""

import argparse
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
from stat import S_IFREG
import subprocess
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


REPOSITORY = Path(__file__).resolve().parents[1]
SOURCE_FILE_MODE = S_IFREG | 0o644
WEB_BUILD_FILES = {
    ".dockerignore", ".gcloudignore", "Dockerfile", "next.config.ts",
    "package-lock.json", "package.json", "tsconfig.json",
}
MIGRATION_BUILD_FILES = {
    "prisma.config.ts", "prisma/schema.prisma", "prisma/migrations/migration_lock.toml",
    "tools/migration-job/Dockerfile", "tools/migration-job/package-lock.json",
    "tools/migration-job/package.json", "tools/migration-job/run.mjs",
}
PILOT_SERVICE_FILES = {
    "assessment": {
        "tools/assessment-service/Dockerfile", "tools/assessment-service/package.json",
        "tools/assessment-service/package-lock.json", "scripts/serve-assessments.ts",
    },
    "processor": {
        "tools/evidence-processor/Dockerfile", "tools/evidence-processor/package.json",
        "tools/evidence-processor/package-lock.json", "scripts/process-evidence.ts",
    },
    "parser": {
        "tools/evidence-extractor/Dockerfile", "tools/evidence-extractor/requirements.txt",
        "tools/evidence-extractor/extract_evidence.py", "tools/evidence-extractor/serve.py",
    },
}


def release_contents(commit: str) -> dict[str, bytes]:
    git_archive = subprocess.check_output(
        ["git", "archive", "--format=zip", commit], cwd=REPOSITORY,
    )
    with ZipFile(BytesIO(git_archive)) as source:
        paths = {entry.filename for entry in source.infolist() if not entry.is_dir()}
        migration_paths = sorted(
            path for path in paths
            if path.startswith("prisma/migrations/") and path.endswith("/migration.sql")
        )
        if not migration_paths:
            raise ValueError("The selected commit contains no application migrations.")
        web_paths = WEB_BUILD_FILES | {path for path in paths if path.startswith("src/")}
        migration_context_paths = MIGRATION_BUILD_FILES | set(migration_paths)
        files = {f"web/{path}": source.read(path) for path in web_paths}
        files.update({f"migration/{path}": source.read(path) for path in migration_context_paths})
        files["migration/Dockerfile"] = source.read("tools/migration-job/Dockerfile")

    manifest = {
        "sourceCommit": commit,
        "migrationVersions": [Path(path).parent.name for path in migration_paths],
        "sha256": {path: sha256(data).hexdigest() for path, data in sorted(files.items())},
    }
    files["release.json"] = (json.dumps(manifest, indent=2) + "\n").encode("utf-8")
    return files


def pilot_contents(base_commit: str) -> tuple[str, dict[str, bytes]]:
    listed_paths = subprocess.check_output(
        ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], cwd=REPOSITORY,
    ).decode("utf-8").split("\0")
    source_paths = {
        path for path in listed_paths if path.startswith("src/")
        and not path.startswith("src/generated/") and Path(path).suffix in {".ts", ".tsx", ".css"}
    }
    migration_paths = {
        path for path in listed_paths if path.startswith("prisma/migrations/")
        and Path(path).name == "migration.sql"
    }
    if not source_paths or not migration_paths:
        raise ValueError("The pilot checkout must contain application source and migrations.")

    # Read each reviewed source path once so every image uses identical shared files.
    context_paths = {"web": WEB_BUILD_FILES | source_paths, "migration": MIGRATION_BUILD_FILES | migration_paths}
    service_paths = {path for path in source_paths if path.startswith(("src/server/", "src/domain/"))}
    for context, required_paths in PILOT_SERVICE_FILES.items():
        context_paths[context] = required_paths | service_paths if context != "parser" else required_paths
    sources = {}
    for relative_path in sorted(set().union(*context_paths.values())):
        source_path = REPOSITORY / relative_path
        if source_path.resolve() != source_path or not source_path.is_file():
            raise ValueError(f"Expected a regular checkout source file: {relative_path}")
        sources[relative_path] = source_path.read_bytes()

    files = {}
    for context, paths in context_paths.items():
        for path in paths:
            files[f"{context}/{path}"] = sources[path]
            if context != "web" and Path(path).name == "Dockerfile":
                files[f"{context}/Dockerfile"] = sources[path]

    manifest = {
        "source": "working-tree",
        "baseCommit": base_commit,
        "migrationVersions": sorted(Path(path).parent.name for path in migration_paths),
        "sha256": {path: sha256(data).hexdigest() for path, data in sorted(files.items())},
    }
    manifest_bytes = (json.dumps(manifest, indent=2) + "\n").encode("utf-8")
    files["release.json"] = manifest_bytes
    return sha256(manifest_bytes).hexdigest()[:12], files


def write_release(archive_path: Path, files: dict[str, bytes]) -> None:
    with ZipFile(archive_path, "x", compression=ZIP_DEFLATED) as archive:
        for path, contents in sorted(files.items()):
            entry = ZipInfo(path)
            # Cloud Shell preserves these UNIX modes when extracting the bundle.
            entry.create_system = 3
            entry.external_attr = SOURCE_FILE_MODE << 16
            archive.writestr(entry, contents, compress_type=ZIP_DEFLATED)

    with ZipFile(archive_path) as archive:
        if archive.testzip() is not None or set(archive.namelist()) != set(files):
            raise ValueError("The release ZIP failed integrity verification.")
        for path, contents in files.items():
            entry = archive.getinfo(path)
            if entry.create_system != 3 or entry.external_attr >> 16 != SOURCE_FILE_MODE:
                raise ValueError(f"Unexpected source file permissions: {path}")
            if archive.read(entry) != contents:
                raise ValueError(f"Archived bytes differ from the Git source: {path}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--revision", default="HEAD", help="Git commit or ref for the preparation release")
    source.add_argument("--working-tree", action="store_true", help="Package the current pilot checkout with file hashes")
    parser.add_argument("--output-dir", type=Path, required=True)
    arguments = parser.parse_args()
    commit = subprocess.check_output(
        ["git", "rev-parse", "--verify", "--end-of-options", f"{arguments.revision}^{{commit}}"],
        cwd=REPOSITORY,
        text=True,
    ).strip()
    if arguments.working_tree:
        release_id, files = pilot_contents(commit)
        filename = f"cliath-dev-pilot-rollout-{release_id}.zip"
        source_description = f"the working tree based on {commit}"
    else:
        filename = f"cliath-dev-preparation-rollout-{commit[:7]}.zip"
        files = release_contents(commit)
        source_description = commit
    archive_path = arguments.output_dir / filename
    write_release(archive_path, files)
    print(f"Verified {len(files)} release files from {source_description}")
    print(f"Archive: {archive_path}")
    print(f"SHA-256: {sha256(archive_path.read_bytes()).hexdigest()}")


if __name__ == "__main__":
    main()

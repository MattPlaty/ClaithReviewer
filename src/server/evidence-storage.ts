import { readBoundedBody } from "./bounded-body.ts";
import type { WorkloadToken } from "./google-workload-token.ts";

interface StoredObject {
  generation: string;
  byteSize: number;
}

export interface EvidenceStorage {
  bucket: string;
  create(object: string, bytes: Uint8Array, mediaType: string): Promise<StoredObject & { reused: boolean }>;
  read(object: string, generation: string, byteLimit: number): Promise<Uint8Array>;
}

export function validEvidenceBucket(name: string): boolean {
  return /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(name);
}

export function googleEvidenceStorage(bucket: string, accessToken: WorkloadToken, fetchResponse = fetch): EvidenceStorage {
  if (!validEvidenceBucket(bucket)) throw new Error("evidence_storage_bucket_invalid");
  const baseAddress = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucket)}/o`;
  const uploadAddress = `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(bucket)}/o`;
  const fields = "bucket,name,generation,size";

  async function request(address: URL, options: RequestInit = {}) {
    const headers = new Headers(options.headers);
    headers.set("Authorization", `Bearer ${await accessToken()}`);
    return fetchResponse(address, {
      ...options, headers, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(20000),
    });
  }

  async function objectMetadata(response: Response, expectedName: string): Promise<StoredObject> {
    if (!response.ok) throw new Error("evidence_storage_unavailable");
    const metadata = await response.json() as { bucket?: string; name?: string; generation?: string; size?: string };
    const byteSize = Number(metadata.size);
    if (metadata.bucket !== bucket || metadata.name !== expectedName ||
      typeof metadata.generation !== "string" || !/^[1-9][0-9]{0,29}$/.test(metadata.generation) ||
      !Number.isSafeInteger(byteSize) || byteSize < 1) {
      throw new Error("evidence_storage_metadata_invalid");
    }
    return { generation: metadata.generation, byteSize };
  }

  return {
    bucket,
    async create(object, bytes, mediaType) {
      const address = new URL(uploadAddress);
      address.search = new URLSearchParams({ uploadType: "media", ifGenerationMatch: "0", name: object, fields }).toString();
      const uploaded = await request(address, {
        method: "POST", headers: { "Content-Type": mediaType }, body: new Uint8Array(bytes),
      });
      if (uploaded.status !== 412) return { ...await objectMetadata(uploaded, object), reused: false };

      // A retry can encounter an earlier successful upload whose database commit failed.
      await uploaded.body?.cancel();
      const existingAddress = new URL(`${baseAddress}/${encodeURIComponent(object)}`);
      existingAddress.searchParams.set("fields", fields);
      return { ...await objectMetadata(await request(existingAddress), object), reused: true };
    },
    async read(object, generation, byteLimit) {
      const address = new URL(`${baseAddress}/${encodeURIComponent(object)}`);
      address.search = new URLSearchParams({ alt: "media", generation, ifGenerationMatch: generation }).toString();
      const response = await request(address);
      if (!response.ok) throw new Error("evidence_storage_unavailable");
      return readBoundedBody(response.body, byteLimit);
    },
  };
}

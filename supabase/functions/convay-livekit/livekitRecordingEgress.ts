import { EgressClient, EncodedFileOutput, EncodedFileType, S3Upload } from "npm:livekit-server-sdk@2.19.2";
import { createRecordingEgress, type EgressEvidence, type RecordingEgressTransport } from "./recordingProvider.ts";

export interface RecordingProviderConfig {
  livekitUrl: string;
  livekitApiKey: string;
  livekitApiSecret: string;
  storageEndpoint: string;
  storageRegion: string;
  storageAccessKey: string;
  storageSecretKey: string;
  supabaseProjectRef: string;
}
/** The approved storage location is server configuration, not request JSON.
 * Use a private recording bucket; bucket privacy is verified separately by
 * the SQL/storage release gate. Do not configure this with public keys or
 * put S3 credentials in client configuration. */
export function createLiveKitRecordingTransport(config: RecordingProviderConfig): RecordingEgressTransport {
  if (!/^wss:\/\/[a-z0-9.-]+(?::\d+)?\/?$/i.test(config.livekitUrl)
    || !/^[a-z0-9]{20}$/.test(config.supabaseProjectRef)
    || config.storageEndpoint !== "https://" + config.supabaseProjectRef + ".storage.supabase.co/storage/v1/s3"
    || !/^[a-z0-9-]{2,40}$/.test(config.storageRegion)
    || !config.livekitApiKey || !config.livekitApiSecret
    || !config.storageAccessKey || !config.storageSecretKey) {
    throw new Error("Authorized private recording provider is not configured.");
  }
  const client = new EgressClient(config.livekitUrl.replace(/^wss:/i, "https:"), config.livekitApiKey, config.livekitApiSecret);
  // Do not return raw provider responses: they may include storage request
  // configuration and must never be serialized to a browser or logs.
  const project = (value: Awaited<ReturnType<EgressClient["stopEgress"]>>): EgressEvidence => {
    // Recover an ACK-lost job only from the provider's exact original
    // single MP4 output request and destination, never room membership alone.
    const request=value.request.case==="roomComposite"?value.request.value:undefined;
    const f=request?.fileOutputs.length===1?request.fileOutputs[0]:undefined;
    const s3=f?.output.case==="s3"?f.output.value:undefined;
    const privateRequestedOutputKey=request?.roomName===value.roomName
      && !request.streamOutputs.length&&!request.segmentOutputs.length&&!request.imageOutputs.length
      && f?.fileType===EncodedFileType.MP4&&s3?.bucket==="convay-recordings"
      && s3.endpoint===config.storageEndpoint ? f.filepath : undefined;
    return { egressId: value.egressId, roomName: value.roomName, status: value.status,
      backupStorageUsed: value.backupStorageUsed === true, privateRequestedOutputKey };
  };
  return {
    async list(roomName) {
      return (await client.listEgress({ roomName })).map(project);
    },
    async start(roomName, objectKey) {
      const output = new EncodedFileOutput({
        fileType: EncodedFileType.MP4, filepath: objectKey, disableManifest: true,
        output: { case: "s3", value: new S3Upload({
          accessKey: config.storageAccessKey, secret: config.storageSecretKey,
          region: config.storageRegion, endpoint: config.storageEndpoint,
          bucket: "convay-recordings", forcePathStyle: true,
        }) },
      });
      return project(await client.startRoomCompositeEgress(roomName, { file: output }, { layout: "grid" }));
    },
    async stop(egressId) {
      return project(await client.stopEgress(egressId));
    },
  };
}

export function createLiveKitRecordingProvider(config: RecordingProviderConfig) {
  return createRecordingEgress(createLiveKitRecordingTransport(config));
}

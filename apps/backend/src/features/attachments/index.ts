export { AttachmentRepository } from "./repository"
export type {
  Attachment,
  InsertAttachmentParams,
  InsertAttachmentCopyParams,
  AttachmentWithExtraction,
} from "./repository"

export { AttachmentReferenceRepository } from "./reference-repository"
export type { AttachmentReference, InsertAttachmentReferenceParams } from "./reference-repository"

export { AttachmentUploadRepository } from "./upload-repository"
export type { AttachmentUpload, InsertAttachmentUploadParams } from "./upload-repository"

export { createAttachmentUploadSweepWorker } from "./upload-sweep-worker"
export { LARGE_UPLOAD_MAX_SIZE_BYTES, maxReservableSizeBytes } from "./multipart"

// Fallback access helper — `getDownloadUrl` and create-message validation
// both walk share-grant + inline-reference after their stream-access fast
// path fails. See `access.ts`.
export { isAttachmentReadableViaShareOrReference, unboundAttachmentBlockedForCaller } from "./access"

export { toAttachmentSummary, fetchUploadStatuses, hydrateAttachmentSummaries } from "./summary"

export { AttachmentExtractionRepository } from "./extraction-repository"
export { exceedsExtractionCeiling } from "./extraction-config"
export {
  registerAttachmentExtractionSearchConfigBackfill,
  ATTACHMENT_EXTRACTION_SEARCH_CONFIG_BACKFILL_NAME,
} from "./search-config-backfill"
export type {
  AttachmentExtraction,
  InsertAttachmentExtractionParams,
  PdfMetadata,
  PdfSection,
} from "./extraction-repository"

export { PdfPageExtractionRepository } from "./pdf/page-extraction-repository"
export type {
  PdfPageExtraction,
  EmbeddedImage,
  InsertPdfPageExtractionParams,
  UpdatePdfPageExtractionParams,
} from "./pdf/page-extraction-repository"

export { PdfProcessingJobRepository } from "./pdf/job-repository"
export type { PdfProcessingJob, InsertPdfProcessingJobParams } from "./pdf/job-repository"

export { AttachmentService, buildContentDisposition, buildUploadParams, e2eUploadFlagSchema } from "./service"
export type {
  ClaimRefusal,
  CompleteMultipartUploadResult,
  CopyOutcome,
  CreateAttachmentParams,
  UploadedFileFacts,
} from "./service"

export { createAttachmentHandlers } from "./handlers"

export { AttachmentUploadedHandler } from "./uploaded-outbox-handler"
export { AttachmentEmbeddingHandler } from "./embedding-outbox-handler"
export type { AttachmentEmbeddingHandlerConfig } from "./embedding-outbox-handler"

export { createAttachmentEmbeddingWorker } from "./embedding-worker"
export type { AttachmentEmbeddingWorkerDeps } from "./embedding-worker"
export { isContentTypeEmbeddable, MIN_SUMMARY_LENGTH } from "./embedding-config"

export { awaitAttachmentProcessing, hasPendingAttachmentProcessing } from "./await-processing"
export type { AwaitAttachmentProcessingResult } from "./await-processing"

export {
  createMalwareScanner,
  isAttachmentSafeForSharing,
  safetyStatusBlockReason,
  storedContentType,
} from "./upload-safety-policy"
export type {
  AttachmentSafetyPolicy,
  MalwareScanner,
  MalwareScanInput,
  MalwareScanResult,
} from "./upload-safety-policy"

export {
  ImageCaptionService,
  StubImageCaptionService,
  analyzeImage,
  flattenExtractedText,
  isImageAttachment,
  IMAGE_CAPTION_MODEL_ID,
  IMAGE_CAPTION_TEMPERATURE,
  IMAGE_CAPTION_MAX_TOKENS,
  IMAGE_CAPTION_SYSTEM_PROMPT,
  IMAGE_CAPTION_USER_PROMPT,
} from "./image-caption"
export type { ImageCaptionServiceDeps, ImageCaptionServiceLike, ImageAnalysisOutput } from "./image-caption"

export { ImageThumbnailService, shouldGenerateThumbnail } from "./image"
export type { ImageThumbnailServiceDeps, ImageThumbnailServiceLike } from "./image"

export { PdfProcessingService, StubPdfProcessingService, isPdfAttachment } from "./pdf"
export type { PdfProcessingServiceLike, PdfProcessingServiceDeps } from "./pdf"

export { TextProcessingService, StubTextProcessingService } from "./text"
export type { TextProcessingServiceDeps, TextProcessingServiceLike } from "./text"

export { WordProcessingService, StubWordProcessingService, isWordAttachment } from "./word"
export type { WordProcessingServiceDeps, WordProcessingServiceLike } from "./word"

export {
  ExcelProcessingService,
  StubExcelProcessingService,
  isExcelAttachment,
  EXCEL_MAX_ROWS_PER_REQUEST,
  extractExcel,
  validateExcelFormat,
} from "./excel"
export type { ExcelProcessingServiceDeps, ExcelProcessingServiceLike } from "./excel"

export {
  VideoTranscodingService,
  StubVideoTranscodingService,
  ThreaMediaConvertClient,
  VideoTranscodeJobRepository,
  createVideoTranscodeOnDLQ,
  isVideoAttachment,
} from "./video"
export type { VideoTranscodingServiceDeps, VideoTranscodingServiceLike } from "./video"

export {
  AudioProcessingService,
  StubAudioProcessingService,
  createAudioProcessWorker,
  createAudioProcessOnDLQ,
} from "./audio"
export type { AudioProcessingServiceLike } from "./audio"
export { VideoStoryboardService, createVideoStoryboardWorker, createVideoStoryboardOnDLQ } from "./storyboard"
export { resolveMediaTools } from "./ffmpeg"
export type { MediaTools } from "./ffmpeg"

export { createAttachmentFailedOnDLQ } from "./on-dlq"
export { createImageCaptionWorker } from "./image-caption/worker"
export { createImageThumbnailWorker } from "./image/worker"
export { createPdfPrepareWorker } from "./pdf/prepare-worker"
export { createPdfPageWorker } from "./pdf/page-worker"
export { createPdfAssembleWorker } from "./pdf/assemble-worker"
export { createTextProcessingWorker } from "./text/worker"
export { createWordProcessingWorker } from "./word/worker"
export { createExcelProcessingWorker } from "./excel/worker"
export { createVideoTranscodeSubmitWorker } from "./video/submit-worker"
export { createVideoTranscodeCheckWorker } from "./video/check-worker"

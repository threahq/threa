export { AttachmentRepository } from "./repository"
export type { Attachment, InsertAttachmentParams, AttachmentWithExtraction } from "./repository"

export { AttachmentReferenceRepository } from "./reference-repository"

export { AttachmentUploadRepository } from "./upload-repository"
export type { AttachmentUpload } from "./upload-repository"

export { createAttachmentUploadSweepWorker } from "./upload-sweep-worker"
export { LARGE_UPLOAD_MAX_SIZE_BYTES, maxReservableSizeBytes } from "./multipart"

// Fallback access helper — `getDownloadUrl` and create-message validation
// both walk share-grant + inline-reference after their stream-access fast
// path fails. See `access.ts`.
export { isAttachmentReadableViaShareOrReference, unboundAttachmentBlockedForCaller } from "./access"

export { toAttachmentSummary, fetchUploadStatuses, hydrateAttachmentSummaries } from "./summary"

export { AttachmentExtractionRepository } from "./extraction-repository"
export { exceedsExtractionCeiling } from "./extraction-config"
export { registerAttachmentExtractionSearchConfigBackfill } from "./search-config-backfill"
export type { AttachmentExtraction, PdfSection } from "./extraction-repository"

export { PdfPageExtractionRepository } from "./pdf/page-extraction-repository"

export { PdfProcessingJobRepository } from "./pdf/job-repository"

export { AttachmentService, buildContentDisposition, buildUploadParams, e2eUploadFlagSchema } from "./service"
export type { ClaimRefusal, CompleteMultipartUploadResult } from "./service"

export { createAttachmentHandlers } from "./handlers"

export { AttachmentUploadedHandler } from "./uploaded-outbox-handler"
export { AttachmentEmbeddingHandler } from "./embedding-outbox-handler"

export { createAttachmentEmbeddingWorker } from "./embedding-worker"

export { awaitAttachmentProcessing } from "./await-processing"

export { createMalwareScanner, isAttachmentSafeForSharing, storedContentType } from "./upload-safety-policy"

export {
  ImageCaptionService,
  StubImageCaptionService,
  analyzeImage,
  flattenExtractedText,
  IMAGE_CAPTION_MODEL_ID,
  IMAGE_CAPTION_TEMPERATURE,
  IMAGE_CAPTION_MAX_TOKENS,
  IMAGE_CAPTION_SYSTEM_PROMPT,
  IMAGE_CAPTION_USER_PROMPT,
} from "./image-caption"
export type { ImageAnalysisOutput } from "./image-caption"

export { ImageThumbnailService } from "./image"

export { PdfProcessingService, StubPdfProcessingService } from "./pdf"

export { TextProcessingService, StubTextProcessingService } from "./text"

export { WordProcessingService, StubWordProcessingService } from "./word"

export {
  ExcelProcessingService,
  StubExcelProcessingService,
  EXCEL_MAX_ROWS_PER_REQUEST,
  extractExcel,
  validateExcelFormat,
} from "./excel"

export {
  VideoTranscodingService,
  StubVideoTranscodingService,
  ThreaMediaConvertClient,
  VideoTranscodeJobRepository,
  createVideoTranscodeOnDLQ,
} from "./video"

export {
  AudioProcessingService,
  StubAudioProcessingService,
  createAudioProcessWorker,
  createAudioProcessOnDLQ,
} from "./audio"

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

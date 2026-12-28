export { bytesToBase64, base64ToBytes, utf8Encode, utf8Decode, concatBytes } from "./encoding"

export {
  getSuite,
  generateKeyPair,
  importRecipientPublicKey,
  importRecipientPrivateKey,
  exportPublicKey,
  exportPrivateKey,
  seal,
  open,
  type SealResult,
} from "./hpke"

export {
  ENVELOPE_VERSION,
  encryptPayload,
  decryptPayload,
  decryptPayloadAsString,
  buildMessageAad,
  isMessageAadFor,
  isAadFor,
  type MessageAadBinding,
  type Envelope,
  type EnvelopeRecipient,
  type EnvelopeRecipientPublic,
  type EncryptInput,
  type EncryptResult,
  type DecryptInput,
} from "./envelope"

export {
  STREAM_ENVELOPE_VERSION,
  generateStreamKey,
  sealMessage,
  openMessage,
  openMessageAsString,
  wrapStreamKey,
  unwrapStreamKey,
  buildWrapAad,
  buildNameAad,
  buildSummaryAad,
  buildTranscriptAad,
  buildDecisionAad,
  buildDecisionNoteAad,
  type StreamEnvelope,
  type SealMessageInput,
  type SealMessageResult,
  type OpenMessageInput,
  type StreamKeyWrap,
  type WrapStreamKeyInput,
  type UnwrapStreamKeyInput,
} from "./stream-key"

export {
  ATTACHMENT_AAD,
  ATTACHMENT_KEY_GENERATION,
  decryptAttachmentBytes,
  encryptAttachmentBytes,
  type AttachmentRef,
  type EncryptedAttachment,
} from "./attachment"

export {
  E2E_PAYLOAD_VERSION,
  serializeSealedPayload,
  parseSealedPayload,
  isAttachmentRef,
  isSealedSourceItem,
  isDocLike,
  type E2eSealedPayload,
  type ParsedSealedPayload,
  type SealedSourceItem,
  type SealedPayloadExtras,
} from "./sealed-payload"

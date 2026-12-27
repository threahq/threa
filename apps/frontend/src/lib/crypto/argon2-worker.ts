import { argon2idHash, type Argon2idInput, type Argon2idReply } from "./argon2"

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<Argon2idInput>) => void) | null
  postMessage(message: Argon2idReply, transfer?: Transferable[]): void
}

scope.onmessage = ({ data }) => {
  argon2idHash(data).then(
    (hash) => scope.postMessage({ hash }, [hash.buffer]),
    (error: unknown) => scope.postMessage({ error: error instanceof Error ? error.message : String(error) })
  )
}

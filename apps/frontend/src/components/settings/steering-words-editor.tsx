import { useRef, useState, type KeyboardEvent, type ReactNode } from "react"
import { Plus, X } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { VOICE_STEERING_BASE_TERMS, VOICE_STEERING_WORDS_MAX, VOICE_STEERING_WORD_MAX_LENGTH } from "@threahq/types"
import { cn } from "@/lib/utils"
import { SETTING_CONTROL_HEIGHT, SettingEmptyNote, SettingRow, settingIds } from "./setting-primitives"
import { FOCUS_FALLBACK, FOCUS_ITEM, FOCUS_SCOPE, useFocusAfterRemoval } from "./use-focus-after-removal"

const BUILT_IN_NOTE = `${new Intl.ListFormat("en", { type: "conjunction" }).format(VOICE_STEERING_BASE_TERMS)} are always included.`

interface SteeringWordsEditorProps {
  setting: "steering-words" | "shared-steering-words"
  description?: ReactNode
  words: string[]
  ready: boolean
  busy: boolean
  canEdit: boolean
  onChange: (next: string[]) => void
}

export function SteeringWordsEditor({
  setting,
  description,
  words,
  ready,
  busy,
  canEdit,
  onChange,
}: SteeringWordsEditorProps) {
  const [draft, setDraft] = useState("")
  const [notice, setNotice] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const focusAfterRemoval = useFocusAfterRemoval()

  const atLimit = words.length >= VOICE_STEERING_WORDS_MAX
  const writable = ready && canEdit && !busy
  let placeholder = notice ? "Already included" : "Add a word"
  if (atLimit) placeholder = "Word limit reached"

  const addWord = () => {
    const term = draft.trim()
    if (!term || !writable || atLimit) return
    const existing = new Set([...words, ...VOICE_STEERING_BASE_TERMS].map((w) => w.toLowerCase()))
    if (existing.has(term.toLowerCase())) {
      setNotice(`"${term}" is already included.`)
      setDraft("")
      inputRef.current?.focus()
      return
    }
    setNotice(null)
    onChange([...words, term.slice(0, VOICE_STEERING_WORD_MAX_LENGTH)])
    setDraft("")
    inputRef.current?.focus()
  }

  const removeWord = (term: string, button: HTMLElement) => {
    if (!writable) return
    focusAfterRemoval(button)
    onChange(words.filter((w) => w !== term))
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" || event.key === ",") {
      event.preventDefault()
      addWord()
    }
  }

  const addField = canEdit ? (
    <div className="flex gap-2">
      <Input
        {...FOCUS_FALLBACK}
        ref={inputRef}
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value)
          if (notice) setNotice(null)
        }}
        onKeyDown={handleKeyDown}
        maxLength={VOICE_STEERING_WORD_MAX_LENGTH}
        disabled={!writable || atLimit}
        placeholder={placeholder}
        aria-label="Add a dictation steering word"
        aria-describedby={settingIds(setting).description}
        className={cn(SETTING_CONTROL_HEIGHT, "min-w-0 flex-1")}
      />
      <Button
        type="button"
        variant="outline"
        className={cn(SETTING_CONTROL_HEIGHT, "shrink-0")}
        onClick={addWord}
        disabled={!writable || atLimit || !draft.trim()}
      >
        <Plus className="h-4 w-4" aria-hidden />
        Add
      </Button>
    </div>
  ) : undefined

  return (
    <div {...FOCUS_SCOPE}>
      <SettingRow setting={setting} labelFor={false} description={description} control={addField}>
        {canEdit && (
          <p className="sr-only" aria-live="polite">
            {notice}
          </p>
        )}
        <div className="space-y-2">
          {words.length > 0 && (
            <div className="flex flex-wrap gap-x-2 gap-y-4 sm:gap-2">
              {words.map((term) => (
                <Badge key={term} variant="outline" className="gap-1 pr-1 font-normal">
                  {term}
                  {canEdit ? (
                    <button
                      {...FOCUS_ITEM}
                      type="button"
                      onClick={(event) => removeWord(term, event.currentTarget)}
                      disabled={!writable}
                      className="-my-3 inline-flex size-11 items-center justify-center rounded-full hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 sm:-my-1 sm:size-6 [@media(pointer:coarse)]:-my-3 [@media(pointer:coarse)]:size-11"
                      aria-label={`Remove ${term}`}
                    >
                      <X className="h-3 w-3" aria-hidden />
                    </button>
                  ) : null}
                </Badge>
              ))}
            </div>
          )}
          <SettingEmptyNote>
            {words.length === 0 && "No words yet. "}
            {BUILT_IN_NOTE}
          </SettingEmptyNote>
        </div>
      </SettingRow>
    </div>
  )
}

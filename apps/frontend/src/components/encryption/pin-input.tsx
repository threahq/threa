import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp"

export const PIN_LENGTH = 6
export function PinInput({
  value,
  onChange,
  onComplete,
  disabled,
  autoFocus,
  ariaLabel = "PIN",
}: {
  value: string
  onChange: (value: string) => void
  onComplete?: (value: string) => void
  disabled?: boolean
  autoFocus?: boolean
  ariaLabel?: string
}) {
  return (
    <InputOTP
      maxLength={PIN_LENGTH}
      value={value}
      onChange={onChange}
      onComplete={onComplete}
      disabled={disabled}
      autoFocus={autoFocus}
      inputMode="numeric"
      pattern="[0-9]*"
      aria-label={ariaLabel}
      containerClassName="justify-center"
    >
      <InputOTPGroup>
        {Array.from({ length: PIN_LENGTH }, (_, i) => (
          <InputOTPSlot key={i} index={i} />
        ))}
      </InputOTPGroup>
    </InputOTP>
  )
}

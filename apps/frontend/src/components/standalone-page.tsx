import { ThreaLogo } from "@/components/threa-logo"

export function StandalonePage({ children }: { children?: React.ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background">
      <div className="flex w-full max-w-md flex-col items-center gap-8 p-6">
        <ThreaLogo size="lg" />
        {children}
      </div>
    </div>
  )
}

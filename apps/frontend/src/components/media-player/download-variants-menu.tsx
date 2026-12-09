import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"

interface DownloadVariantsMenuProps {
  children: React.ReactNode
  onProcessed(): void
  onOriginal(): void
}

export function DownloadVariantsMenu({ children, onProcessed, onOriginal }: DownloadVariantsMenuProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[160px]">
        <DropdownMenuItem onClick={onProcessed}>Download processed</DropdownMenuItem>
        <DropdownMenuItem onClick={onOriginal}>Download original</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

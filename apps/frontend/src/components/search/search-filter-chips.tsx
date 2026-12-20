import { RemovableValue } from "@/components/ui/removable-value"
import { getFilterLabel, removeFilterFromQuery, type ParsedFilter } from "@/lib/search-query-parser"

interface SearchFilterChipsProps {
  query: string
  parsedFilters: ParsedFilter[]
  onQueryChange: (query: string) => void
}

export function SearchFilterChips({ query, parsedFilters, onQueryChange }: SearchFilterChipsProps) {
  if (parsedFilters.length === 0) return null

  return (
    <div className="contents">
      {parsedFilters.map((filter, index) => (
        <RemovableValue
          key={`${filter.raw}-${index}`}
          className="text-xs"
          removeLabel={`Remove filter ${getFilterLabel(filter)}`}
          onRemove={() => onQueryChange(removeFilterFromQuery(query, index))}
        >
          <span className="text-muted-foreground">{filter.type}:</span>
          <span className="min-w-0 truncate">{getFilterLabel(filter)}</span>
        </RemovableValue>
      ))}
    </div>
  )
}

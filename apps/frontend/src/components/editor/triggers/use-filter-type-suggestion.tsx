import { useCallback } from "react"
import { rankMatches } from "@/lib/match-score"
import { useSuggestion } from "./use-suggestion"
import { FilterTypeList } from "./filter-type-list"
import { FILTER_TYPE_OPTIONS, type FilterTypeItem } from "./filter-type-extension"

export function filterFilterTypes(items: FilterTypeItem[], query: string): FilterTypeItem[] {
  return rankMatches(items, query, (item) => ({
    labels: [item.label, item.value],
    keywords: [item.description],
  }))
}

export function useFilterTypeSuggestion(options: FilterTypeItem[] = FILTER_TYPE_OPTIONS) {
  const getItems = useCallback(() => options, [options])

  const renderList = useCallback(
    (props: {
      ref: React.RefObject<import("./suggestion-list").SuggestionListRef | null>
      items: FilterTypeItem[]
      clientRect: (() => DOMRect | null) | null
      command: (item: FilterTypeItem) => void
    }) => <FilterTypeList ref={props.ref} items={props.items} clientRect={props.clientRect} command={props.command} />,
    []
  )

  const { suggestionConfig, renderSuggestionList, isActive, close } = useSuggestion<FilterTypeItem>({
    extensionName: "filterType",
    getItems,
    filterItems: filterFilterTypes,
    renderList,
  })

  return {
    suggestionConfig,
    renderFilterTypeList: renderSuggestionList,
    isActive,
    close,
  }
}

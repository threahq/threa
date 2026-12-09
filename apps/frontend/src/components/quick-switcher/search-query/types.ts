export type FilterType = "from" | "with" | "in" | "type" | "status" | "after" | "before"

export interface FilterNode {
  type: "filter"
  filterType: FilterType
  value: string
  resolvedId?: string
}

export interface TextNode {
  type: "text"
  text: string
  isQuoted?: boolean
}

export type QueryNode = FilterNode | TextNode

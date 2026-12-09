import {
  createContext,
  useContext,
  useInsertionEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from "react"

interface SelectorStore<T> {
  value: T
  listeners: Set<() => void>
}

export function createSelectorContext<T>(defaultValue: T) {
  const Context = createContext<SelectorStore<T> | null>(null)

  function Provider({ value, children }: { value: T; children: ReactNode }) {
    const [store] = useState<SelectorStore<T>>(() => ({ value, listeners: new Set() }))
    useInsertionEffect(() => {
      store.value = value
    }, [store, value])
    useLayoutEffect(() => {
      for (const listener of store.listeners) listener()
    }, [store, value])
    return <Context.Provider value={store}>{children}</Context.Provider>
  }

  function useSelector<S>(select: (value: T) => S): S {
    const store = useContext(Context)
    const [, rerender] = useReducer((count: number) => count + 1, 0)
    const selected = select(store ? store.value : defaultValue)
    const latest = useRef({ select, selected })
    useLayoutEffect(() => {
      latest.current = { select, selected }
      if (store && !Object.is(select(store.value), selected)) rerender()
    })
    useLayoutEffect(() => {
      if (!store) return
      const listener = () => {
        const { select: latestSelect, selected: latestSelected } = latest.current
        if (!Object.is(latestSelect(store.value), latestSelected)) rerender()
      }
      store.listeners.add(listener)
      return () => {
        store.listeners.delete(listener)
      }
    }, [store])
    return selected
  }

  return { Provider, useSelector }
}

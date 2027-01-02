export function createEmittedValues<T>(...initial: T[]) {
  let unseen = initial
  return {
    record: (value: T) => {
      unseen.push(value)
    },
    consumeEcho: (value: T): boolean => {
      const index = unseen.indexOf(value)
      unseen = index === -1 ? [] : unseen.slice(index)
      return index !== -1
    },
  }
}

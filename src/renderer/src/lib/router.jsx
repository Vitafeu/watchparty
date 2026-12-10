/**
 * @file Minimal navigation: a stack of `{ name, params }` routes.
 */

import { createContext, useCallback, useContext, useMemo, useState } from 'react'

const RouterCtx = createContext(null)

/**
 * Provides the current route, `navigate(name, params, { replace })` and `back()`.
 *
 * @param {{ children: import('react').ReactNode }} props
 */
export function RouterProvider ({ children }) {
  const [stack, setStack] = useState([{ name: 'home', params: {} }])

  const navigate = useCallback((name, params = {}, { replace = false } = {}) => {
    setStack((s) => {
      const next = { name, params }
      if (replace) return [...s.slice(0, -1), next]
      // A click on a sidebar entry starts from scratch
      if (['home', 'search', 'library', 'downloads', 'party', 'settings'].includes(name) && !params.keep) return [next]
      return [...s, next].slice(-30)
    })
    document.querySelector('.main')?.scrollTo({ top: 0 })
  }, [])

  const back = useCallback(() => setStack((s) => (s.length > 1 ? s.slice(0, -1) : s)), [])

  const value = useMemo(() => ({ route: stack.at(-1), canGoBack: stack.length > 1, navigate, back }), [stack, navigate, back])
  return <RouterCtx.Provider value={value}>{children}</RouterCtx.Provider>
}

/** @returns {{ route: { name: string, params: object }, canGoBack: boolean, navigate: Function, back: Function }} Router. */
export const useRouter = () => useContext(RouterCtx)

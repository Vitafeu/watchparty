/**
 * @file Entry point of the interface: global styles, state and navigation providers.
 */

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/big-shoulders-display'
import '@fontsource-variable/instrument-sans'
import './styles/global.css'
import { StoreProvider } from './lib/store.jsx'
import { RouterProvider } from './lib/router.jsx'
import App from './App.jsx'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <StoreProvider>
      <RouterProvider>
        <App />
      </RouterProvider>
    </StoreProvider>
  </StrictMode>
)

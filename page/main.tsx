/** Puts the page into the document, once the app lets it in. Everything else is brought by {@link App}. */

import { isLetIn } from './shut-out.ts'
import { createRoot } from 'react-dom/client'
import './main.css'
import { App } from './App.tsx'

if (await isLetIn) {
  const place = document.getElementById('page')
  if (place === null) throw new Error('index.html has no place for the page')
  createRoot(place).render(<App />)
}

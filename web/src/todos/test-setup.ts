import '@testing-library/jest-dom/vitest'
import { afterAll } from 'vitest'

// The chat store writes its cache two seconds after a change. A file that ends sooner
// would leave that timer to fire with no window, which fails the whole run although
// every test passed. Closing the page writes it now and clears the timer.
afterAll(() => {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('pagehide'))
})

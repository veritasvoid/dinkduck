// Plans rounds off the main thread, so the screen never freezes while the scheduler thinks.
import { planRounds } from './scheduler.js?v=13';
self.onmessage = e => {
  const { id, params } = e.data;
  try { self.postMessage({ id, plan: planRounds(params) }); } catch (err) { self.postMessage({ id, error: String(err) }); }
};

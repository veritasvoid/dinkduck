// Firebase web config for live sync. These values are public identifiers (safe in a web page);
// access is controlled by the database rules in database.rules.json.
export const FIREBASE_CONFIG = {
  apiKey: "AIzaSyCHCG3VRaRtS63R9rcCVHSbP1SF2EnxmxA",
  authDomain: "dinkduck-34cfa.firebaseapp.com",
  databaseURL: "https://dinkduck-34cfa-default-rtdb.firebaseio.com",
  projectId: "dinkduck-34cfa",
  storageBucket: "dinkduck-34cfa.firebasestorage.app",
  messagingSenderId: "833728943722",
  appId: "1:833728943722:web:10021b12fe99cf6d86dc13",
};

// Push alerts ("You're up on Court 2..."). The public key is safe to publish; its private half
// lives only in the Cloudflare Worker's secrets. Paste the Worker's URL below once it's deployed,
// e.g. "https://dinkduck-push.yourname.workers.dev". Until then players can still turn alerts on;
// nothing gets sent until the URL is set.
// enabled: false turns round alerts off for everyone (no bell, no alerts in settings, nothing sent),
// while keeping phones' sign-ups so alerts come back as they were when it's set to true again.
export const PUSH_CONFIG = {
  enabled: false,
  vapidPublicKey: "BKcxTF4S0NDy3OVAOB_UuK-6mxoAaImrGK0rgK4rnONJRnctG88iD-W9q_fcbTjYbTB2hSt2EgFf5jC3QNqP5WQ",
  workerUrl: "https://dinkduck-push.veritasvoid2025.workers.dev",
};

// set-bogo.js — turn buy-one-get-one on or off for products (bogoProducts/{slug}),
// the same switch as Admin → BOGO. Run from GitHub: Actions → "Set BOGO
// products" → Run workflow, with the product slugs and on/off.
//   node set-bogo.js "r-3,semaglutide" on
const admin = require('firebase-admin');

async function main() {
  const slugs = String(process.argv[2] || '').split(/[\s,]+/).filter(Boolean);
  const on = /^(on|true|yes|1)$/i.test(process.argv[3] || 'on');
  if (!slugs.length) throw new Error('No product slugs given.');
  const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || '{}');
  admin.initializeApp({ credential: admin.credential.cert(sa) });
  const db = admin.firestore();
  for (const slug of slugs) {
    await db.collection('bogoProducts').doc(slug).set({ active: on });
    console.log('BOGO ' + (on ? 'on' : 'off') + ': ' + slug);
  }
  const all = await db.collection('bogoProducts').where('active', '==', true).get();
  console.log('Now buy-one-get-one: ' + all.docs.map((d) => d.id).sort().join(', '));
}
main().catch((e) => { console.error(e.message); process.exit(1); });

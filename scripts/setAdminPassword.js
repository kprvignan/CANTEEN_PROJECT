const admin = require('firebase-admin');
const bcrypt = require('bcryptjs');

if (process.argv.length < 4) {
  console.error('Usage: node scripts/setAdminPassword.js <ADMIN_USERID> <NEW_PASSWORD>');
  process.exit(1);
}

const adminUserId = process.argv[2];
const newPassword = process.argv[3];

const serviceAccount = require('../firebaseServiceAccountKey.json');

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount)
});

const db = admin.firestore();

(async () => {
  try {
    console.log(`Looking up user with userId='${adminUserId}'`);
    const snap = await db.collection('users').where('userId', '==', adminUserId).limit(1).get();
    if (snap.empty) {
      console.error('No user found with that userId. Aborting.');
      process.exit(2);
    }

    const doc = snap.docs[0];
    const docId = doc.id;

    const salt = await bcrypt.genSalt(10);
    const hashed = await bcrypt.hash(newPassword, salt);

    await db.collection('users').doc(docId).update({ password: hashed });

    console.log(`Password updated for user doc id: ${docId} (userId=${adminUserId}).`);
    process.exit(0);
  } catch (err) {
    console.error('Error updating admin password:', err && err.stack ? err.stack : err);
    process.exit(3);
  }
})();

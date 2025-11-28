const admin = require('firebase-admin');

const serviceAccount = require('../firebaseServiceAccountKey.json');

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount)
});

const db = admin.firestore();

(async () => {
  try {
    const snap = await db.collection('users').get();
    if (snap.empty) {
      console.log('No users found in Firestore `users` collection.');
      process.exit(0);
    }
    console.log('Users in Firestore:');
    snap.docs.forEach(doc => {
      const data = doc.data();
      console.log(`- docId: ${doc.id}  userId: ${data.userId || '(no userId)'}  fullName: ${data.fullName || '(no name)'}  roles: ${JSON.stringify(data.roles || [])}`);
    });
    process.exit(0);
  } catch (err) {
    console.error('Error listing users:', err && err.stack ? err.stack : err);
    process.exit(2);
  }
})();

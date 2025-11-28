const admin = require('firebase-admin');
const bcrypt = require('bcryptjs');

if (process.argv.length < 4) {
  console.error('Usage: node scripts/createAdmin.js <ADMIN_USERID> <PASSWORD> [FULL_NAME] [EMAIL]');
  process.exit(1);
}

const adminUserId = process.argv[2];
const password = process.argv[3];
const fullName = process.argv[4] || 'Default Admin';
const email = process.argv[5] || 'admin@vignancanteen.com';

const serviceAccount = require('../firebaseServiceAccountKey.json');

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount)
});

const db = admin.firestore();

(async () => {
  try {
    const snap = await db.collection('users').where('userId', '==', adminUserId).limit(1).get();
    if (!snap.empty) {
      console.error('A user with that userId already exists. Aborting to avoid duplicate.');
      process.exit(2);
    }

    const salt = await bcrypt.genSalt(10);
    const hashed = await bcrypt.hash(password, salt);

    const docRef = await db.collection('users').add({
      fullName,
      userId: adminUserId,
      email,
      password: hashed,
      phone: '',
      roles: ['admin', 'employee', 'student', 'faculty'],
      staffDetails: {
        role: 'Administrator',
        allowedSections: ['dashboard','menu','specials','orders','staff','users','feedback','profile']
      }
    });

    console.log(`Created admin user doc: ${docRef.id} (userId=${adminUserId}).`);
    process.exit(0);
  } catch (err) {
    console.error('Error creating admin:', err && err.stack ? err.stack : err);
    process.exit(3);
  }
})();

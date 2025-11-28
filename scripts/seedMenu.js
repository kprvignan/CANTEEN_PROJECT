const admin = require('firebase-admin');
const serviceAccount = require('../firebaseServiceAccountKey.json');

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount)
});

const db = admin.firestore();

async function seed() {
  try {
    const snap = await db.collection('menuItems').limit(1).get();
    if (!snap.empty) {
      console.log('menuItems collection already has data; aborting seed.');
      process.exit(0);
    }

    const samples = [
      {
        name: 'Veg Chapathi',
        category: 'bread',
        price: 30,
        description: 'Soft chapathi served with vegetable curry.',
        isAvailable: true,
        isSpecial: false,
        diet: 'veg',
        imageUrl: 'https://placehold.co/600x400/6a0dad/FFFFFF?text=Chapathi'
      },
      {
        name: 'Schezwan Noodles',
        category: 'noodles',
        price: 70,
        description: 'Spicy schezwan noodles.',
        isAvailable: true,
        isSpecial: true,
        diet: 'veg',
        imageUrl: 'https://placehold.co/600x400/6a0dad/FFFFFF?text=Noodles'
      },
      {
        name: 'Chicken Biryani',
        category: 'rice',
        price: 120,
        description: 'Aromatic chicken biryani.',
        isAvailable: true,
        isSpecial: false,
        diet: 'non-veg',
        imageUrl: 'https://placehold.co/600x400/6a0dad/FFFFFF?text=Biryani'
      }
    ];

    for (const item of samples) {
      await db.collection('menuItems').add(item);
      console.log('Added:', item.name);
    }

    console.log('Seeding complete.');
    process.exit(0);
  } catch (err) {
    console.error('Seeding failed:', err);
    process.exit(1);
  }
}

seed();

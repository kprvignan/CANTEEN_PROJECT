
const express = require('express');
const admin = require('firebase-admin');
const Razorpay = require('razorpay');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const ngrok = require('@ngrok/ngrok');
const QRCode = require('qrcode');
require('dotenv').config();

const app = express();



const PORT = process.env.PORT || 3000;

// --- Middleware ---
// Serve static files and allow extensionless URLs to resolve to .html files (e.g. /terms -> /terms.html)
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));
app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true, limit: '5mb' }));

app.use(session({
    secret: process.env.SESSION_SECRET || 'vignan-canteen-super-secret-key',
    resave: false,
    saveUninitialized: true,
    cookie: {
        secure: process.env.NODE_ENV === 'production',
        httpOnly: true,
        maxAge: 24 * 60 * 60 * 1000
    }
}));

// --- Firebase Initialization ---
const serviceAccount = require('./firebaseServiceAccountKey.json'); // Place your Firebase service account key here
admin.initializeApp({
    credential: admin.credential.cert(serviceAccount),
    databaseURL: 'https://<your-project-id>.firebaseio.com' // Replace with your Firebase project URL
});
const db = admin.firestore();

// --- Razorpay Initialization ---
const razorpay = new Razorpay({
    key_id: process.env.RAZORPAY_KEY_ID,
    key_secret: process.env.RAZORPAY_KEY_SECRET
});
// Expose Razorpay key to client (safe) and endpoints for verifying payments
app.get('/api/payment/key', (req, res) => {
    try {
        res.json({ key: process.env.RAZORPAY_KEY_ID });
    } catch (err) {
        console.error('Error fetching razorpay key:', err);
        res.status(500).json({ message: 'Unable to fetch payment key.' });
    }
});

// Create Razorpay order
app.post('/api/payment/order', async (req, res) => {
    try {
        const { amount, currency = 'INR', receipt, notes } = req.body;
        if (!amount) return res.status(400).json({ message: 'Amount is required.' });
        const options = {
            amount: Math.round(amount * 100), // Razorpay expects paise
            currency,
            receipt: receipt || `rcpt_${Date.now()}`,
            payment_capture: 1,
            notes: notes || {}
        };
        const order = await razorpay.orders.create(options);
        res.json(order);
    } catch (err) {
        console.error('Error creating Razorpay order:', err);
        res.status(500).json({ message: 'Unable to create payment order.' });
    }
});

// Verify Razorpay payment signature
app.post('/api/payment/verify', (req, res) => {
    try {
        const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;
        const key_secret = process.env.RAZORPAY_KEY_SECRET;
        const hmac = crypto.createHmac('sha256', key_secret);
        hmac.update(razorpay_order_id + '|' + razorpay_payment_id);
        const generated_signature = hmac.digest('hex');
        if (generated_signature === razorpay_signature) {
            res.json({ success: true });
        } else {
            res.status(400).json({ success: false, message: 'Invalid signature.' });
        }
    } catch (err) {
        console.error('Error verifying Razorpay payment:', err);
        res.status(500).json({ message: 'Payment verification failed.' });
    }
});

// NOTE: Razorpay payment verification endpoint moved below authentication middleware

// --- Firestore Collections ---
// Example: db.collection('users'), db.collection('orders'), etc.
// You will need to refactor all data access logic below to use Firestore queries.

// --- Helper Functions ---

// --- Helper Functions ---
async function createDefaultAdmin() {
    const defaultUserId = 'ADMIN2510';
    const defaultPassword = 'ADMIN2510';
    const usersRef = db.collection('users');
    const existingAdminSnap = await usersRef.where('userId', '==', defaultUserId).get();
    if (existingAdminSnap.empty) {
        console.log(`Attempting to create default admin: ${defaultUserId}`);
        try {
            const salt = await bcrypt.genSalt(10);
            const hashedPassword = await bcrypt.hash(defaultPassword, salt);

            const allAdminSections = ['dashboard', 'menu', 'specials', 'orders', 'staff', 'users', 'feedback', 'profile'];

            await usersRef.add({
                fullName: 'Default Admin',
                userId: defaultUserId,
                email: 'admin@vignancanteen.com',
                password: hashedPassword,
                phone: '9999900000',
                roles: ['admin', 'employee', 'student', 'faculty'],
                staffDetails: {
                    role: 'CEO / Administrator',
                    allowedSections: allAdminSections
                }
            });
            console.log('✅ Default Admin (ADMIN2510) created successfully.');
        } catch (error) {
            console.error('⚠️ Error creating default admin:', error);
        }
    } else {
        console.log(`Default Admin (ADMIN2510) already exists. ✅`);
    }
}

// Create default faculty account
async function createDefaultFaculty() {
    const defaultFacultyId = 'FAC001';
    const defaultPassword = 'faculty123';
    try {
        const existingSnap = await db.collection('users').where('userId', '==', defaultFacultyId).where('roles', 'array-contains', 'faculty').limit(1).get();
        if (existingSnap.empty) {
            console.log(`Creating default faculty account: ${defaultFacultyId}`);
            const salt = await bcrypt.genSalt(10);
            const hashedPassword = await bcrypt.hash(defaultPassword, salt);
            const defaultFaculty = {
                fullName: 'Dr. Faculty Member',
                userId: defaultFacultyId,
                email: 'faculty@vignanuniversity.com',
                password: hashedPassword,
                phone: '8888811111',
                roles: ['faculty'],
                facultyDetails: {
                    department: 'Computer Science',
                    status: 'active',
                    totalOrders: 0,
                    totalSpent: 0
                },
                createdAt: new Date()
            };
            await db.collection('users').add(defaultFaculty);
            console.log('✅ Default Faculty (FAC001) created successfully.');
        } else {
            console.log(`Default Faculty (FAC001) already exists. ✅`);
        }
    } catch (error) {
        console.error('⚠️ Error creating default faculty:', error && error.stack ? error.stack : error);
    }
}

async function isCanteenCurrentlyOpen() {
    try {
        // If a Mongoose model exists use it, otherwise read from Firestore singleton document
        let statusDoc = null;
        if (typeof CanteenStatus !== 'undefined') {
            statusDoc = await CanteenStatus.findOne({ singleton: 'status' });
            if (!statusDoc) return true;
        } else {
            const snap = await db.collection('canteenStatus').doc('status').get();
            if (!snap.exists) return true;
            statusDoc = snap.data();
        }

        if (statusDoc && statusDoc.isOpen === false) {
            return false;
        }

        // If no schedule is present, consider canteen open
        if (!statusDoc.startTime || !statusDoc.endTime) {
            return true;
        }

        const now = new Date();
        const currentHoursIST = parseInt(now.toLocaleString("en-US", { timeZone: "Asia/Kolkata", hour: '2-digit', hour12: false }), 10);
        const currentMinutesIST = parseInt(now.toLocaleString("en-US", { timeZone: "Asia/Kolkata", minute: '2-digit' }), 10);
        const currentTimeMinutes = currentHoursIST * 60 + currentMinutesIST;

        const [startHour, startMinute] = String(statusDoc.startTime).split(':').map(Number);
        const [endHour, endMinute] = String(statusDoc.endTime).split(':').map(Number);
        const startTotalMinutes = (startHour || 0) * 60 + (startMinute || 0);
        const endTotalMinutes = (endHour || 0) * 60 + (endMinute || 0);

        let isWithinSchedule;
        if (endTotalMinutes > startTotalMinutes) {
            isWithinSchedule = currentTimeMinutes >= startTotalMinutes && currentTimeMinutes < endTotalMinutes;
        } else {
            isWithinSchedule = currentTimeMinutes >= startTotalMinutes || currentTimeMinutes < endTotalMinutes;
        }

        return isWithinSchedule;
    } catch (err) {
        console.error('isCanteenCurrentlyOpen error:', err);
        return true;
    }
}

async function recalculateCartTotals(cart) {
    if (!cart || cart.items.length === 0) {
        cart.totalAmount = 0;
        cart.discountAmount = 0;
        cart.finalAmount = 0;
        return cart;
    }

    const menuItemIds = cart.items.map(item => item.menuItem);
    const menuItems = await MenuItem.find({ '_id': { $in: menuItemIds } });
    const priceMap = new Map(menuItems.map(item => [item._id.toString(), item.price]));

    const subtotal = cart.items.reduce((total, item) => {
        const price = priceMap.get(item.menuItem.toString()) || 0;
        item.price = price;
        return total + (price * item.quantity);
    }, 0);

    cart.totalAmount = subtotal;

    let discount = 0;
    if (cart.appliedCoupon && cart.appliedCoupon.code) {
        const discountPercentage = cart.appliedCoupon.discountPercentage || 0;
        discount = (subtotal * discountPercentage) / 100;
    }

    cart.discountAmount = discount;
    cart.finalAmount = subtotal - discount;

    return cart;
}

// --- Middleware for Authentication ---
const requireLogin = (req, res, next) => {
    if (!req.session || !req.session.userId) {
        return res.status(401).json({ message: 'Authentication required. Please login.' });
    }
    next();
};

// --- Razorpay Payment Route (moved below authentication middleware) ---
app.post('/api/payment/create-order', requireLogin, async (req, res) => {
    try {
        const { amount, currency = 'INR', receipt, orderDocId } = req.body;
        if (!amount || !receipt) {
            return res.status(400).json({ message: 'Amount and receipt are required.' });
        }
        const options = {
            amount: Math.round(amount * 100), // Razorpay expects amount in paise
            currency,
            receipt,
            payment_capture: 1
        };
        const order = await razorpay.orders.create(options);

        // If client supplied an existing Firestore order doc id, update that document
        if (orderDocId) {
            const orderRef = db.collection('orders').doc(orderDocId);
            const snap = await orderRef.get();
            if (snap.exists) {
                await orderRef.update({
                    razorpayOrderId: order.id,
                    amount,
                    currency,
                    receipt,
                    paymentCreatedAt: new Date(),
                    status: 'Pending'
                });
            } else {
                // fallback: create a new record if the provided id doesn't exist
                await db.collection('orders').add({
                    razorpayOrderId: order.id,
                    amount,
                    currency,
                    receipt,
                    userId: req.session.userId,
                    status: 'Pending',
                    createdAt: new Date()
                });
            }
        } else {
            // Save order to Firestore
            await db.collection('orders').add({
                razorpayOrderId: order.id,
                amount,
                currency,
                receipt,
                userId: req.session.userId,
                status: 'Pending',
                createdAt: new Date()
            });
        }

        res.json({ order });
    } catch (error) {
        console.error('Razorpay Order Error:', error);
        res.status(500).json({ message: 'Error creating payment order.' });
    }
});

// Verify Razorpay payment (called by client after payment success)
app.post('/api/payment/verify', requireLogin, async (req, res) => {
    try {
        const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;
        if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
            return res.status(400).json({ message: 'Missing payment verification parameters.' });
        }

        const generated_signature = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET || razorpay.key_secret)
            .update(`${razorpay_order_id}|${razorpay_payment_id}`)
            .digest('hex');

        if (generated_signature !== razorpay_signature) {
            console.warn('Razorpay signature mismatch', { razorpay_order_id, razorpay_payment_id });
            return res.status(400).json({ message: 'Payment verification failed.' });
        }

        // Save payment record to Firestore
        const paymentRecord = {
            razorpayOrderId: razorpay_order_id,
            razorpayPaymentId: razorpay_payment_id,
            razorpaySignature: razorpay_signature,
            userId: req.session ? req.session.userId : null,
            verifiedAt: new Date(),
            status: 'paid'
        };
        await db.collection('payments').add(paymentRecord);

        // Update related order document if present
        const orderSnap = await db.collection('orders').where('razorpayOrderId', '==', razorpay_order_id).limit(1).get();
        if (!orderSnap.empty) {
            const doc = orderSnap.docs[0];
            await db.collection('orders').doc(doc.id).update({ status: 'Paid', paymentConfirmedAt: new Date(), razorpayPaymentId: razorpay_payment_id });
        }

        res.json({ success: true, message: 'Payment verified successfully.' });
    } catch (err) {
        console.error('Payment verification error:', err && err.stack ? err.stack : err);
        res.status(500).json({ message: 'Payment verification failed due to server error.' });
    }
});

// --- ROLE-BASED ACCESS CONTROL MIDDLEWARE ---
const requireStaff = (req, res, next) => {
    if (!req.session || !req.session.userId || !['admin', 'employee'].includes(req.session.activeRole)) {
        // Log session state for debugging staff access denials
        try {
            console.warn('requireStaff denied access. Session:', {
                hasSession: !!req.session,
                userId: req.session ? req.session.userId : null,
                activeRole: req.session ? req.session.activeRole : null,
                staffRole: req.session ? req.session.staffRole : null,
                roles: req.session ? req.session.roles : null
            });
        } catch (logErr) {
            console.warn('requireStaff denied access and failed to log session details:', logErr);
        }
        return res.status(403).json({ message: 'Staff access required for this action. Ensure you are logged in as admin or staff.' });
    }
    next();
};

const requireAdminOrManager = (req, res, next) => {
    if (!req.session || !req.session.userId) {
        return res.status(401).json({ message: 'Authentication required.' });
    }
    const isAdmin = req.session.activeRole === 'admin';
    const isManager = req.session.activeRole === 'employee' && req.session.staffRole === 'Manager';
    if (!isAdmin && !isManager) {
        return res.status(403).json({ message: 'Administrator or Manager access required.' });
    }
    next();
};

const requireOrderProcessor = (req, res, next) => {
    if (!req.session || !req.session.userId) {
        return res.status(401).json({ message: 'Authentication required.' });
    }
    const isAdmin = req.session.activeRole === 'admin';
    const allowedStaffRoles = ['Manager', 'Chef', 'Counter Staff'];
    const isAllowedEmployee = req.session.activeRole === 'employee' && allowedStaffRoles.includes(req.session.staffRole);

    if (!isAdmin && !isAllowedEmployee) {
        return res.status(403).json({ message: 'You do not have permission to manage orders.' });
    }
    next();
};

const checkPermission = (section) => {
    return (req, res, next) => {
        if (!req.session || !req.session.userId) {
            return res.status(401).json({ message: 'Authentication required.' });
        }
        
        const allowedSections = req.session.allowedSections || [];
        
        if (req.session.activeRole === 'admin') {
            return next();
        }
        
        if (allowedSections.includes(section)) {
            next();
        } else {
            const userId = req.session.userId || 'Unknown';
            const activeRole = req.session.activeRole || 'Unknown';
            console.warn(`Permission Denied: User ${userId} (Role: ${activeRole}) tried to access restricted section: ${section}`);
            return res.status(403).json({ message: `Access Denied. You do not have permission to access the '${section}' section.` });
        }
    };
};

// --- HTML File Serving ---
const publicPath = path.join(__dirname, 'public');
app.get('/', (req, res) => res.sendFile(path.join(publicPath, 'login.html')));
app.get('/login', (req, res) => res.sendFile(path.join(publicPath, 'login.html')));
app.get('/index', (req, res) => res.sendFile(path.join(publicPath, 'index.html')));
app.get('/orders', requireLogin, (req, res) => res.sendFile(path.join(publicPath, 'orders.html')));
app.get('/profile', requireLogin, (req, res) => res.sendFile(path.join(publicPath, 'profile.html')));
app.get('/menu', requireLogin, (req, res) => res.sendFile(path.join(publicPath, 'menu.html')));
app.get('/admin', requireStaff, (req, res) => res.sendFile(path.join(publicPath, 'admin.html')));
app.get('/staff', requireLogin, (req, res) => res.sendFile(path.join(publicPath, 'staff.html')));
app.get('/adminlogin', (req, res) => res.sendFile(path.join(publicPath, 'adminlogin.html')));
app.get('/employeelogin', (req, res) => res.sendFile(path.join(publicPath, 'employeelogin.html')));
app.get('/l', (req, res) => res.sendFile(path.join(publicPath, 'l.html')));

// Policy pages (explicit routes for extensionless URLs used in footer links)
app.get('/refund', (req, res) => res.sendFile(path.join(publicPath, 'refund.html')));
app.get('/terms', (req, res) => res.sendFile(path.join(publicPath, 'terms.html')));
app.get('/shipping', (req, res) => res.sendFile(path.join(publicPath, 'shipping.html')));
app.get('/privacy', (req, res) => res.sendFile(path.join(publicPath, 'privacy.html')));
app.get('/contact', (req, res) => res.sendFile(path.join(publicPath, 'contact.html')));

// --- PUBLIC API ROUTES (No Auth Required) ---
app.get('/api/public/order-queue', async (req, res) => {
    try {
        // Use Firestore to fetch recent orders with status Preparing or Ready
        const ordersRef = db.collection('orders')
            .where('status', 'in', ['Preparing', 'Ready'])
            .orderBy('orderDate', 'asc')
            .limit(6);

        const snap = await ordersRef.get();
        const queue = snap.docs.map(d => ({ orderId: d.data().orderId, status: d.data().status }));
        res.json(queue);
    } catch (err) {
        console.error("Error fetching order queue:", err && err.stack ? err.stack : err);
        // If Firestore requires a composite index or returns FAILED_PRECONDITION, return an empty queue instead of erroring
        const message = (err && err.message) ? err.message : 'Could not fetch order queue.';
        if (message.includes('requires an index') || (err && err.code === 9)) {
            console.warn('Order queue query blocked by Firestore index requirement; returning empty queue.');
            return res.json([]);
        }
        res.status(500).json({ message });
    }
});

app.get('/api/public/status', async (req, res) => {
    try {
        const isOpen = await isCanteenCurrentlyOpen();
        res.json({ isOpen });
    } catch (err) {
        console.error("Error fetching public canteen status:", err);
        res.json({ isOpen: true });
    }
});

app.get('/api/public/announcements', async (req, res) => {
    try {
        const snap = await db.collection('announcements').orderBy('postDate', 'desc').limit(1).get();
        const latestAnnouncement = snap.empty ? [] : snap.docs.map(d => d.data());
        res.json(latestAnnouncement);
    } catch (err) {
        console.error("Error fetching public announcements:", err);
        res.status(500).json({ message: 'Could not fetch announcements.' });
    }
});

app.get('/api/public/specials', async (req, res) => {
    try {
        const snap = await db.collection('menuItems')
            .where('isAvailable', '==', true)
            .where('isSpecial', '==', true)
            .get();
        const specials = snap.docs.map(d => ({ _id: d.id, ...d.data() }));
        res.json(specials);
    } catch (error) {
        console.error("Error fetching today's specials:", error);
        res.status(500).json({ message: 'Could not fetch today\'s specials.' });
    }
});

app.get('/api/public/recommended-items', async (req, res) => {
    try {
        // Firestore doesn't support the same aggregation pipeline easily; return top available non-special items as a simple fallback
        const snap = await db.collection('menuItems')
            .where('isAvailable', '==', true)
            .where('isSpecial', '==', false)
            .limit(4)
            .get();

        const items = snap.docs.map(d => ({ _id: d.id, ...d.data() }));
        res.json(items);
    } catch (error) {
        console.error("Error fetching recommended items:", error);
        res.status(500).json({ message: 'Could not fetch recommendations.' });
    }
});

// --- API Routes ---

// -- Authentication & Session --
app.get('/api/session', async (req, res) => {
    if (req.session && req.session.userId) {
        try {
            // Use Firestore document lookup instead of Mongoose
            const userDoc = await db.collection('users').doc(req.session.userId).get();
            if (!userDoc.exists) {
                console.warn(`User with session ID ${req.session.userId} not found in Firestore. Destroying session.`);
                req.session.destroy(() => {
                    res.json({ loggedIn: false });
                });
                return;
            }

            const user = userDoc.data();

            let permissions = [];
            if (req.session.activeRole === 'admin') {
                permissions = ['dashboard', 'menu', 'specials', 'orders', 'staff', 'users', 'feedback', 'profile'];
            } else if (req.session.activeRole === 'employee') {
                permissions = user?.staffDetails?.allowedSections || [];
            }

            req.session.allowedSections = permissions;

            res.json({
                loggedIn: true,
                fullName: req.session.fullName || user.fullName,
                activeRole: req.session.activeRole,
                staffRole: req.session.staffRole || user.staffDetails?.role || null,
                roles: req.session.roles || user.roles,
                allowedSections: permissions,
                profilePicture: user.profilePicture || null,
                email: user.email || null,
                userId: user.userId || null
            });
        } catch (error) {
            console.error("Session fetch error:", error);
            if (req.session) {
                req.session.destroy(() => {
                    res.json({ loggedIn: false });
                });
            } else {
                res.json({ loggedIn: false });
            }
        }
    } else {
        res.json({ loggedIn: false });
    }
});

app.post('/api/signup', async (req, res) => {
    try {
        const { fullName, userId, email, password, acceptedTerms } = req.body;
        if (!fullName || !userId || !email || !password) {
            return res.status(400).json({ message: 'Please fill all required fields.' });
        }
        if (!acceptedTerms) {
            return res.status(400).json({ message: 'You must accept the Terms & Conditions to register.' });
        }
        // Check for existing user in Firestore
        const userSnap = await db.collection('users')
            .where('userId', '==', userId)
            .get();
        const emailSnap = await db.collection('users')
            .where('email', '==', email)
            .get();
        if (!userSnap.empty || !emailSnap.empty) {
            return res.status(400).json({ message: 'A user with this ID or email already exists.' });
        }
        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(password, salt);
        await db.collection('users').add({
            fullName,
            userId,
            email,
            password: hashedPassword,
            roles: ['student'],
            acceptedTermsAt: new Date()
        });
        res.status(201).json({ message: 'User created successfully! You can now log in.' });
    } catch (error) {
        console.error("Signup Error:", error);
        res.status(500).json({ message: 'Server error during signup.' });
    }
});

// UPDATED LOGIN ENDPOINT - Properly handles faculty login
app.post('/api/login', async (req, res) => {
    try {
        const { userId, password, role } = req.body;

        if (!userId || !password || !role) {
            return res.status(400).json({ message: 'User ID, password, and role are required.' });
        }

        // Normalize role to lowercase for backend processing
        const normalizedRole = role.toLowerCase();
        
        // Firestore user lookup
        const userSnap = await db.collection('users').where('userId', '==', userId).get();
        if (userSnap.empty) {
            return res.status(401).json({ message: 'Invalid credentials. Please check your ID.' });
        }
        const userDoc = userSnap.docs[0];
        const user = userDoc.data();

        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) {
            return res.status(401).json({ message: 'Invalid credentials. Please check your password.' });
        }

        // Check if user has the requested role
        if (!user.roles.includes(normalizedRole)) {
            return res.status(403).json({ message: `Access denied. You are not registered as a ${role}.` });
        }

        req.session.userId = userDoc.id;
        req.session.fullName = user.fullName;
        req.session.roles = user.roles;
        req.session.activeRole = normalizedRole;

        // Set role-specific session data
        if (normalizedRole === 'employee') {
            req.session.staffRole = user.staffDetails?.role;
            req.session.allowedSections = user.staffDetails?.allowedSections || [];
        }
        if (normalizedRole === 'admin') {
            req.session.allowedSections = ['dashboard', 'menu', 'specials', 'orders', 'staff', 'users', 'feedback', 'profile'];
        }
        // Faculty doesn't need special session data beyond the role

        // Determine destination based on role
        let destination;
        if (normalizedRole === 'admin' || normalizedRole === 'employee') {
            destination = '/admin';
        } else {
            destination = '/index'; // Students and faculty go to main dashboard
        }

        res.json({
            message: 'Login successful!',
            user: { 
                fullName: user.fullName, 
                role: normalizedRole,
                userId: user.userId
            },
            destination: destination
        });

    } catch (error) {
        console.error("Login Error:", error);
        res.status(500).json({ message: 'Server error during login.' });
    }
});

app.post('/api/employee-login', async (req, res) => {
    try {
        const { userId, password } = req.body;
        if (!userId || !password) {
            return res.status(400).json({ message: 'Staff ID and password are required.' });
        }

        // Firestore user lookup
        const userSnap = await db.collection('users').where('userId', '==', userId).get();
        if (userSnap.empty) {
            return res.status(401).json({ message: 'Invalid credentials.' });
        }
        const userDoc = userSnap.docs[0];
        const user = userDoc.data();

        // Only allow employee or admin roles
        if (!user.roles.includes('employee') && !user.roles.includes('admin')) {
            return res.status(403).json({ message: 'Access denied. This ID is not registered as a staff member.' });
        }

        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) {
            return res.status(401).json({ message: 'Invalid credentials.' });
        }

        req.session.userId = userDoc.id;
        req.session.fullName = user.fullName;
        req.session.roles = user.roles;

        if (user.roles.includes('admin')) {
            req.session.activeRole = 'admin';
            req.session.allowedSections = ['dashboard', 'menu', 'specials', 'orders', 'staff', 'users', 'feedback', 'profile'];
        } else {
            req.session.activeRole = 'employee';
            req.session.staffRole = user.staffDetails ? user.staffDetails.role : 'Default';
            req.session.allowedSections = user.staffDetails ? user.staffDetails.allowedSections : [];
        }

        res.json({
            message: 'Login successful!',
            destination: '/admin'
        });

    } catch (error) {
        console.error("Employee Login Error:", error);
        res.status(500).json({ message: 'Server error during login.' });
    }
});

app.post('/api/auth/login', async (req, res) => {
    try {
        const { userId, password, role } = req.body;

        if (!userId || !password) {
            return res.status(400).json({ message: 'Please provide an ID and password.' });
        }

        if (role !== 'admin') {
            return res.status(403).json({ message: 'This login form is for administrators only.' });
        }

        // Use Firestore to find the admin user (avoid Mongoose dependency)
        const userSnap = await db.collection('users').where('userId', '==', userId).limit(1).get();
        if (userSnap.empty) {
            return res.status(401).json({ message: 'Invalid credentials. Please try again.' });
        }

        const userDoc = userSnap.docs[0];
        const user = userDoc.data();

        const isMatch = await bcrypt.compare(password, user.password || '');
        if (!isMatch) return res.status(401).json({ message: 'Invalid credentials. Please try again.' });

        if (!Array.isArray(user.roles) || !user.roles.includes('admin')) {
            return res.status(403).json({ message: 'Access denied. You do not have administrator permissions.' });
        }

        req.session.userId = userDoc.id;
        req.session.fullName = user.fullName;
        req.session.roles = user.roles;
        req.session.activeRole = 'admin';
        req.session.allowedSections = ['dashboard', 'menu', 'specials', 'orders', 'staff', 'users', 'feedback', 'profile'];

        res.json({ message: 'Admin login successful!', destination: '/admin' });

    } catch (error) {
        console.error("Admin Login Error:", error);
        res.status(500).json({ message: 'Server error during login.' });
    }
});

// UPDATED PASSWORD RESET ENDPOINT
app.post('/api/reset-password', async (req, res) => {
    try {
        const { userId, email, newPassword, role } = req.body;
        if (!userId || !email || !newPassword) {
            return res.status(400).json({ message: 'Please provide ID, email, and a new password.' });
        }

        // Normalize role to lowercase
        const normalizedRole = role.toLowerCase();

        const user = await User.findOne({ userId, email });

        if (!user) {
            return res.status(404).json({ message: 'User not found. Please check your ID and email.' });
        }

        if (!user.roles.includes(normalizedRole)) {
            return res.status(403).json({ message: `The provided ID is not registered as a ${role}.` });
        }

        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(newPassword, salt);

        user.password = hashedPassword;
        await user.save();

        res.json({ message: 'Password has been reset successfully. You can now log in.' });

    } catch (error) {
        console.error("Password Reset Error:", error);
        res.status(500).json({ message: 'Server error during password reset.' });
    }
});

app.post('/api/logout', (req, res) => {
    if (req.session) {
        req.session.destroy(err => {
            if (err) {
                return res.status(500).json({ message: 'Could not log out, please try again.' });
            }
            res.clearCookie('connect.sid');
            res.json({ message: 'Logged out successfully!' });
        });
    } else {
        res.clearCookie('connect.sid');
        res.json({ message: 'Logged out successfully!' });
    }
});

app.get('/api/auth/check', async (req, res) => {
    try {
        const hasSession = !!(req.session && req.session.userId);
        let role = req.session && req.session.activeRole ? req.session.activeRole : null;
        console.log(`[auth/check] called - hasSession=${hasSession} role=${role}`);

        if (!hasSession) return res.status(401).json({ authenticated: false });

        let staffRole = req.session.staffRole || null;
        if (!staffRole) {
            try {
                const userDoc = await db.collection('users').doc(req.session.userId).get();
                if (userDoc.exists) {
                    const user = userDoc.data();
                    staffRole = user.staffDetails && user.staffDetails.role ? user.staffDetails.role : null;
                    req.session.staffRole = staffRole;
                    req.session.allowedSections = user.staffDetails && user.staffDetails.allowedSections ? user.staffDetails.allowedSections : (req.session.allowedSections || []);
                    req.session.fullName = req.session.fullName || user.fullName || null;
                    role = req.session.activeRole || role;
                    console.log(`[auth/check] hydrated staffRole=${staffRole} allowedSections=${JSON.stringify(req.session.allowedSections)}`);
                }
            } catch (e) {
                console.error('[auth/check] DB lookup failed:', e);
            }
        }

        return res.json({ authenticated: true, role: role, staffRole: staffRole || null, fullName: req.session.fullName || null });
    } catch (error) {
        console.error('Session check error:', error);
        return res.status(500).json({ authenticated: false });
    }
});

// -- Menu API --
app.get('/api/menu-items', async (req, res) => {
    try {
        const { diet } = req.query;
        // Use Firestore as the data source (MenuItem Mongoose model may not exist in this repo)
        let collectionRef = db.collection('menuItems');
        if (diet === 'veg') {
            collectionRef = collectionRef.where('diet', '==', 'veg');
        }

        // Try to order by category and name for predictable ordering; Firestore will require indexes for some compound queries
        try {
            const snap = await collectionRef.orderBy('category').orderBy('name').get();
            const items = snap.docs.map(d => {
                const data = d.data();
                data._id = d.id;
                return data;
            });
            res.json(items);
        } catch (innerErr) {
            // If Firestore complains about indexes or another issue, fall back to unordered fetch
            console.warn('Menu query ordering failed, falling back to unordered fetch:', innerErr.message || innerErr);
            try {
                const snap = await collectionRef.get();
                const items = snap.docs.map(d => ({ _id: d.id, ...d.data() }));
                res.json(items);
            } catch (fallbackErr) {
                console.error('Error fetching menu items from Firestore (fallback):', fallbackErr && fallbackErr.stack ? fallbackErr.stack : fallbackErr);
                const msg = (fallbackErr && fallbackErr.message) ? fallbackErr.message : 'Error fetching menu items.';
                // Return the server-provided message to the client so the UI can show the detailed error (useful for debugging)
                res.status(500).json({ message: msg });
            }
        }
    } catch (error) {
        console.error('Unexpected error in /api/menu-items:', error && error.stack ? error.stack : error);
        const msg = (error && error.message) ? error.message : 'Error fetching menu items.';
        res.status(500).json({ message: msg });
    }
});

// -- Session Cart API (Logged-out users) --
app.get('/api/session-cart', (req, res) => {
    if (!req.session.cart || !req.session.cart.items) {
        return res.json({ items: [], totalAmount: 0 });
    }
    res.json(req.session.cart);
});

app.post('/api/session-cart', async (req, res) => {
    try {
        console.log('[SESSION-CART] incoming body:', req.body);
        const { menuItemId, quantity } = req.body;
        if (!menuItemId || !quantity) return res.status(400).json({ message: 'menuItemId and quantity are required.' });

        // Fetch menu item from Firestore (doc id expected)
        const doc = await db.collection('menuItems').doc(menuItemId).get();
        if (!doc.exists) return res.status(404).json({ message: 'Menu item not found.' });
        const menuItem = doc.data();

        // Unavailability check
        if (menuItem.isAvailable === false) return res.status(400).json({ message: `${menuItem.name} is currently unavailable.` });

        if (!req.session.cart) {
            req.session.cart = { items: [], totalAmount: 0, finalAmount: 0, discountAmount: 0 };
        }

        const cart = req.session.cart;
        const itemIndex = cart.items.findIndex(p => p.menuItemId === menuItemId);

        if (itemIndex > -1) {
            cart.items[itemIndex].quantity += quantity;
        } else {
            cart.items.push({
                menuItemId: menuItemId,
                quantity: quantity,
                name: menuItem.name,
                price: menuItem.price,
                imageUrl: menuItem.imageUrl || null,
                diet: menuItem.diet || null
            });
        }

        cart.totalAmount = cart.items.reduce((total, item) => total + (item.price * item.quantity), 0);
        cart.discountAmount = cart.discountAmount || 0;
        cart.finalAmount = cart.totalAmount - (cart.discountAmount || 0);
        req.session.save(() => res.json(cart));

    } catch (error) {
        console.error("Session Cart Error:", error);
        res.status(500).json({ message: 'Error adding to cart.' });
    }
});

// -- DB Cart API (Logged-in users) --
app.get('/api/cart', requireLogin, async (req, res) => {
    try {
        // Return session-stored cart for logged-in users (avoid depending on missing Order model)
        if (req.session && req.session.cart && Array.isArray(req.session.cart.items)) {
            return res.json(req.session.cart);
        }
        return res.json({ items: [], totalAmount: 0, finalAmount: 0, discountAmount: 0 });
    } catch (error) {
        res.status(500).json({ message: "Error fetching cart." });
    }
});

app.post('/api/cart', requireLogin, async (req, res) => {
    try {
        console.log('[CART POST] user:', req.session.userId, 'body:', req.body);
        const { menuItemId, quantity } = req.body;
        if (!menuItemId || !quantity) return res.status(400).json({ message: 'menuItemId and quantity are required.' });

        // Fetch menu item from Firestore
        const doc = await db.collection('menuItems').doc(menuItemId).get();
        if (!doc.exists) return res.status(404).json({ message: 'Menu item not found.' });
        const menuItem = doc.data();
        if (menuItem.isAvailable === false) return res.status(400).json({ message: `${menuItem.name} is currently unavailable.` });

        // Use session cart for logged-in users as a temporary store
        if (!req.session.cart) {
            req.session.cart = { items: [], totalAmount: 0, finalAmount: 0, discountAmount: 0 };
        }
        const cart = req.session.cart;
        const itemIndex = cart.items.findIndex(p => p.menuItemId === menuItemId);
        if (itemIndex > -1) {
            cart.items[itemIndex].quantity += quantity;
        } else {
            cart.items.push({ menuItemId, quantity, name: menuItem.name, price: menuItem.price, imageUrl: menuItem.imageUrl || null });
        }

        cart.totalAmount = cart.items.reduce((total, item) => total + (item.price * item.quantity), 0);
        cart.discountAmount = cart.discountAmount || 0;
        cart.finalAmount = cart.totalAmount - (cart.discountAmount || 0);

        req.session.save(() => res.status(200).json(cart));
    } catch (error) {
        console.error("Cart Update Error:", error);
        res.status(500).json({ message: 'Error updating cart.' });
    }
});

app.put('/api/cart/item', requireLogin, async (req, res) => {
    try {
        const { menuItemId, quantity } = req.body;
        let cart = await Order.findOne({ user: req.session.userId, status: 'Cart' });
        if (!cart) return res.status(404).json({ message: "Cart not found." });

        const itemIndex = cart.items.findIndex(p => p.menuItem.equals(menuItemId));
        if (itemIndex > -1) {
            if (quantity > 0) {
                // Check if item is available before updating quantity
                const menuItem = await MenuItem.findById(menuItemId);
                if (!menuItem.isAvailable) {
                    // Remove item if it becomes unavailable while in cart (or prevent update if quantity is the same)
                    // For simplicity, we only allow quantity reduction or removal if item is unavailable.
                    if (cart.items[itemIndex].quantity < quantity) {
                        return res.status(400).json({ message: `${menuItem.name} is now unavailable. Cannot increase quantity.` });
                    }
                }
                cart.items[itemIndex].quantity = quantity;
            } else {
                cart.items.splice(itemIndex, 1);
            }

            cart = await recalculateCartTotals(cart);
            await cart.save();
            const populatedCart = await cart.populate('items.menuItem');
            res.json(populatedCart);
        } else {
            res.status(404).json({ message: "Item not in cart." });
        }
    } catch(error) {
        res.status(500).json({ message: 'Error updating item quantity.' });
    }
});

app.delete('/api/cart/item/:menuItemId', requireLogin, async (req, res) => {
    const { menuItemId } = req.params;
    try {
        let cart = await Order.findOne({ user: req.session.userId, status: 'Cart' });
        if (!cart) return res.status(404).json({ message: "Cart not found." });

        cart.items = cart.items.filter(item => !item.menuItem.equals(menuItemId));

        cart = await recalculateCartTotals(cart);
        await cart.save();
        const populatedCart = await cart.populate('items.menuItem');
        res.json(populatedCart);
    } catch(error) {
        res.status(500).json({ message: 'Error removing item from cart.' });
    }
});

// -- User Profile API --
app.get('/api/profile', requireLogin, async (req, res) => {
    try {
        // Fetch profile from Firestore using the stored session userId (document id)
        const userDoc = await db.collection('users').doc(req.session.userId).get();
        if (!userDoc.exists) return res.status(404).json({ message: 'User not found.' });

        const user = userDoc.data();
        // Remove sensitive fields before sending
        if (user.password) delete user.password;
        res.json(user);
    } catch (error) {
        res.status(500).json({ message: 'Error fetching user profile.' });
    }
});

app.put('/api/profile', requireLogin, async (req, res) => {
    try {
        const userId = req.session.userId;
        const updateFields = req.body;

        delete updateFields.password;
        delete updateFields.roles;
        delete updateFields.userId;
        delete updateFields.coupons;
        delete updateFields._id;
        delete updateFields.staffDetails;
        delete updateFields.facultyDetails;

        const updatedUser = await User.findByIdAndUpdate(userId, { $set: updateFields }, { new: true }).select('-password');

        if (!updatedUser) {
            return res.status(404).json({ message: 'User not found.' });
        }

        if (updateFields.fullName) {
            req.session.fullName = updateFields.fullName;
        }

        res.json({ message: 'Profile updated successfully!', user: updatedUser });

    } catch (error) {
        console.error("Profile Update Error:", error);
        if (error.code === 11000) {
            return res.status(400).json({ message: 'The provided email is already in use.' });
        }
        res.status(500).json({ message: 'Error updating profile.' });
    }
});

// -- Order & Coupon API --
app.post('/api/cart/apply-coupon', requireLogin, async (req, res) => {
    const { couponCode } = req.body;
    if (!couponCode) return res.status(400).json({ message: "Please provide a coupon code." });

    try {
        const user = await User.findById(req.session.userId);
        const coupon = user.coupons.find(c => c.code === couponCode && new Date(c.expiry) > new Date() && c.status === 'active');

        if (!coupon) return res.status(404).json({ message: "Invalid, expired, or already used coupon." });

        let cart = await Order.findOne({ user: req.session.userId, status: 'Cart' });
        if (!cart || cart.items.length === 0) return res.status(400).json({ message: "Your cart is empty." });

        cart.appliedCoupon = {
            code: coupon.code,
            discountPercentage: coupon.discount
        };

        cart = await recalculateCartTotals(cart);
        await cart.save();
        const populatedCart = await cart.populate('items.menuItem');
        res.json({ message: "Coupon applied!", cart: populatedCart });

    } catch (error) {
        res.status(500).json({ message: "Error applying coupon." });
    }
});

app.post('/api/place-order', requireLogin, async (req, res) => {
    try {
        const canteenIsOpen = await isCanteenCurrentlyOpen();
        if (!canteenIsOpen) {
            return res.status(403).json({ message: 'Cannot place order, the canteen is currently closed.' });
        }

        // Use session cart as the source of truth for placing orders
        const cart = req.session.cart;
        if (!cart || !Array.isArray(cart.items) || cart.items.length === 0) {
            return res.status(400).json({ message: 'Your cart is empty.' });
        }

        // Fetch user from Firestore
        const userRef = db.collection('users').doc(req.session.userId);
        const userSnap = await userRef.get();
        if (!userSnap.exists) return res.status(404).json({ message: 'User not found.' });
        const user = userSnap.data();

        // Recalculate totals server-side and validate availability
        let totalAmount = 0;
        const orderItems = [];
        for (const it of cart.items) {
            const menuDoc = await db.collection('menuItems').doc(it.menuItemId).get();
            if (!menuDoc.exists) return res.status(400).json({ message: `Menu item not found: ${it.menuItemId}` });
            const mi = menuDoc.data();
            if (mi.isAvailable === false) return res.status(400).json({ message: `${mi.name} is currently unavailable.` });
            const price = Number(mi.price || 0);
            const qty = Number(it.quantity || 1);
            totalAmount += price * qty;
            orderItems.push({ menuItemId: menuDoc.id, name: mi.name, price, quantity: qty });
        }

        // Calculate discount if applied
        let discountAmount = 0;
        if (cart.appliedCoupon && cart.appliedCoupon.code) {
            const discountPercentage = cart.appliedCoupon.discountPercentage || cart.appliedCoupon.discount || 0;
            discountAmount = Math.round((totalAmount * discountPercentage) / 100 * 100) / 100;
        }
        const finalAmount = Math.round((totalAmount - discountAmount) * 100) / 100;

        // Generate a unique orderId
        const userIdentifier = (user.userId || req.session.userId || '').toString();
        let newOrderId = '';
        for (let tries = 0; tries < 5; tries++) {
            const randomPart = Math.random().toString(36).substring(2, 6).toUpperCase();
            newOrderId = `VIG${userIdentifier.slice(-4)}-${randomPart}`;
            const existing = await db.collection('orders').where('orderId', '==', newOrderId).limit(1).get();
            if (existing.empty) break;
        }

        const otp = Math.floor(1000 + Math.random() * 9000).toString();
        const orderData = {
            orderId: newOrderId,
            userId: req.session.userId,
            items: orderItems,
            totalAmount,
            discountAmount,
            finalAmount,
            status: 'Pending',
            orderDate: new Date(),
            otp
        };

        const qrData = JSON.stringify({ orderId: newOrderId, otp });
        try {
            orderData.qrCodeDataUrl = await QRCode.toDataURL(qrData);
        } catch (e) {
            console.warn('Failed to generate QR code:', e && e.message ? e.message : e);
            orderData.qrCodeDataUrl = null;
        }

        // Save order to Firestore
        const orderRef = await db.collection('orders').add(orderData);

        // Update faculty stats if applicable
        if (Array.isArray(user.roles) && user.roles.includes('faculty')) {
            const facultyDetails = user.facultyDetails || {};
            const updated = {
                'facultyDetails.totalOrders': (facultyDetails.totalOrders || 0) + 1,
                'facultyDetails.totalSpent': (facultyDetails.totalSpent || 0) + finalAmount
            };
            await userRef.update(updated);
        }

        // Mark coupon as used in user doc if present
        if (cart.appliedCoupon && cart.appliedCoupon.code) {
            const couponCode = cart.appliedCoupon.code;
            const u = userSnap.data();
            const coupons = (u.coupons || []).map(c => c.code === couponCode ? { ...c, status: 'used' } : c);
            await userRef.update({ coupons });
        }

        // Clear session cart
        req.session.cart = { items: [], totalAmount: 0, finalAmount: 0, discountAmount: 0 };
        req.session.save(() => {
            res.json({ success: true, message: 'Order placed successfully!', orderId: orderRef.id });
        });
    } catch (error) {
        console.error("Place Order Error:", error && error.stack ? error.stack : error);
        res.status(500).json({ message: 'Server error while placing order.' });
    }
});

app.get('/api/orders', requireLogin, async (req, res) => {
    try {
        // Fetch orders from Firestore for the logged-in user.
        // Avoid server-side ordering that may require composite indexes; sort in-memory instead.
        let snap;
        try {
            snap = await db.collection('orders').where('userId', '==', req.session.userId).get();
        } catch (err) {
            console.error('Error fetching orders from Firestore:', err && err.stack ? err.stack : err);
            const message = (err && err.message) ? err.message : 'Could not fetch orders.';
            if (message.includes('requires an index') || (err && err.code === 9)) {
                console.warn('Orders query blocked by Firestore index requirement; returning empty list.');
                return res.json([]);
            }
            return res.status(500).json({ message });
        }

        let orders = snap.docs.map(d => ({ _id: d.id, id: d.id, ...d.data() })).filter(o => o.status !== 'Cart');

        // Normalize orderDate to ISO and collect menu item ids to hydrate
        const menuIds = new Set();
        orders.forEach(o => {
            if (o.orderDate && o.orderDate.toDate) {
                o.orderDate = o.orderDate.toDate().toISOString();
            } else if (o.orderDate) {
                try { o.orderDate = new Date(o.orderDate).toISOString(); } catch(e) { o.orderDate = null; }
            } else {
                o.orderDate = null;
            }

            if (Array.isArray(o.items)) {
                o.items.forEach(it => {
                    const mid = it.menuItemId || (it.menuItem && it.menuItem._id) || (it.menuItem && it.menuItem.id);
                    if (mid) menuIds.add(mid);
                });
            }
        });

        // Batch fetch menu items
        const itemMap = {};
        if (menuIds.size) {
            const fetches = Array.from(menuIds).map(id => db.collection('menuItems').doc(id).get());
            const docs = await Promise.all(fetches);
            docs.forEach(d => { if (d.exists) itemMap[d.id] = d.data(); });
        }

        // Attach menu item objects and ensure item names exist
        orders = orders.map(o => {
            if (Array.isArray(o.items)) {
                o.items = o.items.map(it => {
                    const mid = it.menuItemId || (it.menuItem && it.menuItem._id) || (it.menuItem && it.menuItem.id);
                    const menuObj = mid ? itemMap[mid] : (it.menuItem && typeof it.menuItem === 'object' ? it.menuItem : null);
                    return { ...it, menuItem: menuObj || (it.name ? { name: it.name } : null) };
                });
            } else {
                o.items = [];
            }
            return o;
        });

        // Sort by orderDate descending in-memory (handle missing dates gracefully)
        orders.sort((a, b) => {
            const da = a.orderDate ? new Date(a.orderDate).getTime() : 0;
            const dbt = b.orderDate ? new Date(b.orderDate).getTime() : 0;
            return dbt - da;
        });

        res.json(orders);
    } catch (error) {
        console.error('Error fetching orders from Firestore:', error && error.stack ? error.stack : error);
        res.status(500).json({ message: 'Error fetching orders.' });
    }
});

app.get('/api/orders/:id/details', requireLogin, async (req, res) => {
    try {
        const doc = await db.collection('orders').doc(req.params.id).get();
        if (!doc.exists) return res.status(404).json({ message: "Order not found." });

        const order = doc.data();
        if (order.userId !== req.session.userId) return res.status(403).json({ message: "You do not have permission to view this order." });

        // Normalize orderDate
        if (order.orderDate && order.orderDate.toDate) order.orderDate = order.orderDate.toDate().toISOString();
        else if (order.orderDate) {
            try { order.orderDate = new Date(order.orderDate).toISOString(); } catch(e) { order.orderDate = null; }
        } else order.orderDate = null;

        // Hydrate menu items for display (if stored as menuItemId)
        if (Array.isArray(order.items) && order.items.length) {
            const ids = Array.from(new Set(order.items.map(it => it.menuItemId).filter(Boolean)));
            const itemMap = {};
            if (ids.length) {
                const docs = await Promise.all(ids.map(id => db.collection('menuItems').doc(id).get()));
                docs.forEach(d => { if (d.exists) itemMap[d.id] = d.data(); });
            }
            order.items = order.items.map(it => ({ ...it, menuItem: itemMap[it.menuItemId] || (it.menuItem && typeof it.menuItem === 'object' ? it.menuItem : (it.name ? { name: it.name } : null)) }));
        } else {
            order.items = [];
        }

        order._id = doc.id;
        order.id = doc.id;
        res.json(order);
    } catch (error) {
        console.error('Error fetching order details from Firestore:', error && error.stack ? error.stack : error);
        res.status(500).json({ message: 'Error fetching order details.' });
    }
});

app.post('/api/orders/:id/cancel', requireLogin, async (req, res) => {
    try {
        const { id } = req.params;
        const orderRef = db.collection('orders').doc(id);
        const snap = await orderRef.get();
        if (!snap.exists) return res.status(404).json({ message: 'Order not found.' });

        const order = snap.data();
        if (order.userId !== req.session.userId) return res.status(403).json({ message: 'You do not have permission to cancel this order.' });

        if (order.status !== 'Pending') {
            return res.status(400).json({ message: 'This order cannot be cancelled as it is already being processed.' });
        }

        await orderRef.update({ status: 'Cancelled', cancelledAt: new Date() });

        // Create a simple notification document in Firestore
        try {
            await db.collection('notifications').add({
                userId: req.session.userId,
                orderId: id,
                title: 'Order Cancelled',
                message: `Your order #${order.orderId || id} has been successfully cancelled.`,
                type: 'order',
                isRead: false,
                createdAt: new Date()
            });
        } catch (notifErr) {
            console.warn('Failed to create notification in Firestore:', notifErr && notifErr.message ? notifErr.message : notifErr);
        }

        res.json({ message: 'Your order has been cancelled successfully.' });
    } catch (error) {
        console.error('Order Cancellation Error (Firestore):', error && error.stack ? error.stack : error);
        res.status(500).json({ message: 'Server error during order cancellation.' });
    }
});

// -- Coupon API --
app.get('/api/my-coupons', requireLogin, async (req, res) => {
    try {
        const user = await User.findById(req.session.userId).select('coupons');
        const activeCoupons = user.coupons.filter(c => new Date() < new Date(c.expiry) && c.status === 'active');
        res.json(activeCoupons);
    } catch (error) {
        res.status(500).json({ message: 'Error fetching coupons.' });
    }
});

app.post('/api/review', requireLogin, async (req, res) => {
    const { orderId, rating, comment, suggestion } = req.body;
    try {
        const order = await Order.findOne({ _id: orderId, user: req.session.userId });
        if (!order) return res.status(404).json({ message: "Order not found." });
        if (order.review && order.review.rating) return res.status(400).json({ message: "Order already reviewed." });

        order.review = { rating, comment, suggestion, date: new Date() };
        await order.save();
        res.status(200).json({ message: "Review submitted successfully!" });

    } catch (error) {
        res.status(500).json({ message: "Error submitting review." });
    }
});

// -- Notifications API (FIXED VERSION) --
app.get('/api/notifications', requireLogin, async (req, res) => {
    try {
        const notifications = await Notification.find({ user: req.session.userId })
            .sort({ createdAt: -1 })
            .limit(10);

        const unreadCount = await Notification.countDocuments({ user: req.session.userId, isRead: false });

        res.json({ 
            success: true,
            notifications, 
            unreadCount 
        });
    } catch (error) {
        console.error("Error fetching notifications:", error);
        res.status(500).json({ 
            success: false,
            message: "Error fetching notifications." 
        });
    }
});

app.post('/api/notifications/:id/read', requireLogin, async (req, res) => {
    try {
        const notification = await Notification.findOneAndUpdate(
            { _id: req.params.id, user: req.session.userId },
            { $set: { isRead: true } },
            { new: true }
        );

        if (!notification) {
            return res.status(404).json({ 
                success: false,
                message: "Notification not found or you don't have permission to update it." 
            });
        }

        res.json({ 
            success: true,
            message: "Notification marked as read.", 
            notification 
        });
    } catch (error) {
        console.error("Error marking notification as read:", error);
        res.status(500).json({ 
            success: false,
            message: "Error updating notification." 
        });
    }
});

app.post('/api/notifications/mark-all-read', requireLogin, async (req, res) => {
    try {
        await Notification.updateMany(
            { user: req.session.userId, isRead: false },
            { $set: { isRead: true } }
        );
        res.json({ 
            success: true,
            message: "All notifications marked as read." 
        });
    } catch (error) {
        console.error("Error marking notifications as read:", error);
        res.status(500).json({ 
            success: false,
            message: "Error updating notifications." 
        });
    }
});

app.delete('/api/notifications/:id', requireLogin, async (req, res) => {
    try {
        const result = await Notification.findOneAndDelete({
            _id: req.params.id,
            user: req.session.userId
        });

        if (!result) {
            return res.status(404).json({ 
                success: false,
                message: "Notification not found or you don't have permission to delete it." 
            });
        }

        res.json({ 
            success: true,
            message: "Notification deleted successfully." 
        });
    } catch (error) {
        console.error("Error deleting notification:", error);
        res.status(500).json({ 
            success: false,
            message: "Error deleting notification." 
        });
    }
});

app.delete('/api/notifications', requireLogin, async (req, res) => {
    try {
        await Notification.deleteMany({ user: req.session.userId });
        res.json({ 
            success: true,
            message: "All notifications cleared." 
        });
    } catch (error) {
        console.error("Error clearing notifications:", error);
        res.status(500).json({ 
            success: false,
            message: "Error clearing notifications." 
        });
    }
});

// ===================================
// --- ADMIN API ROUTES ---
// ===================================
const adminRouter = express.Router();
adminRouter.use(requireStaff);

adminRouter.get('/notifications/summary', checkPermission('dashboard'), async (req, res) => {
    try {
        const newOrdersCount = await Order.countDocuments({ status: 'Pending' });

        const recentOrders = await Order.find({ status: 'Pending' })
            .sort({ orderDate: -1 })
            .limit(5)
            .populate('user', 'fullName');

        const notifications = recentOrders.map(order => ({
            title: 'New Order Received',
            message: `Order #${order.orderId} from ${order.user.fullName}.`,
            date: order.orderDate,
            isRead: false,
            orderId: order._id
        }));

        res.json({
            newOrdersCount,
            notifications
        });

    } catch (error) {
        console.error("Error fetching notification summary:", error);
        res.status(500).json({ message: 'Error fetching notifications.' });
    }
});

// -- Dashboard & Stats --
adminRouter.get('/stats', checkPermission('dashboard'), async (req, res) => {
    try {
        // Calculate today's start and end
        const todayStart = new Date();
        todayStart.setHours(0, 0, 0, 0);
        const todayEnd = new Date();
        todayEnd.setHours(23, 59, 59, 999);

        // Fetch all orders for today with status Ready or Delivered
        let ordersSnap;
        try {
            ordersSnap = await db.collection('orders')
                .where('orderDate', '>=', todayStart)
                .where('orderDate', '<=', todayEnd)
                .where('status', 'in', ['Ready', 'Delivered'])
                .get();
        } catch (err) {
            // Robust detection for Firestore composite-index / FAILED_PRECONDITION errors
            const msg = err && err.message ? err.message : '';
            const code = err && (err.code || err.status || err.statusCode);
            const isIndexError = msg.includes('requires an index')
                || msg.toLowerCase().includes('create a composite index')
                || msg.toLowerCase().includes('failed precondition')
                || code === 9
                || code === 'FAILED_PRECONDITION'
                || code === 'failed-precondition';

            if (isIndexError) {
                // Try to extract index URL if present for easier debugging
                const urlMatch = msg.match(/https?:\/\/[^\s)]+/i);
                if (urlMatch && urlMatch[0]) {
                    console.warn('Stats query blocked by Firestore index requirement; index URL:', urlMatch[0]);
                } else {
                    console.warn('Stats query blocked by Firestore index requirement; returning zeroed stats.');
                }

                return res.json({
                    todaysRevenue: 0,
                    todaysOrders: 0,
                    totalUsers: 0,
                    unavailableItems: 0
                });
            }
            throw err;
        }
        let todaysRevenue = 0;
        let todaysOrders = 0;
        ordersSnap.forEach(doc => {
            const data = doc.data();
            if (typeof data.finalAmount === 'number') {
                todaysRevenue += data.finalAmount;
            }
            todaysOrders++;
        });

        // Count all users except admins
        const usersSnap = await db.collection('users').where('roles', 'array-contains-any', ['student', 'faculty', 'employee']).get();
        let totalUsers = usersSnap.size;

        // Count unavailable menu items
        const menuSnap = await db.collection('menuItems').where('isAvailable', '==', false).get();
        let unavailableItems = menuSnap.size;

        const stats = {
            todaysRevenue,
            todaysOrders,
            totalUsers,
            unavailableItems
        };
        res.json(stats);
    } catch (error) {
        console.error('Error fetching stats:', error && error.stack ? error.stack : error);
        res.status(500).json({ message: "Error fetching stats." });
    }
});

adminRouter.get('/db-status', checkPermission('dashboard'), (req, res) => {
    const state = mongoose.connection.readyState;
    let status = 'Unknown';
    switch (state) {
        case 0: status = 'Disconnected'; break;
        case 1: status = 'Connected'; break;
        case 2: status = 'Connecting'; break;
        case 3: status = 'Disconnecting'; break;
    }
    res.json({ status: status, code: state });
});

adminRouter.get('/recent-orders', checkPermission('dashboard'), async (req, res) => {
    try {
        const orders = await Order.find({ status: { $ne: 'Cart' }})
            .sort({ orderDate: -1 })
            .limit(5)
            .populate('user', 'fullName');
        res.json(orders);
    } catch (error) {
        res.status(500).json({ message: 'Error fetching recent orders.' });
    }
});

// -- Canteen Status --
adminRouter.get('/canteen-status', checkPermission('dashboard'), async (req, res) => {
    try {
        // Prefer Mongoose model if available, otherwise use Firestore singleton document
        if (typeof CanteenStatus !== 'undefined') {
            let status = await CanteenStatus.findOne({ singleton: 'status' });
            if (!status) {
                status = await new CanteenStatus().save();
            }
            return res.json({
                isOpen: status.isOpen,
                startTime: status.startTime,
                endTime: status.endTime
            });
        }

        // Firestore fallback
        const snap = await db.collection('canteenStatus').doc('status').get();
        if (!snap.exists) {
            // create default doc
            await db.collection('canteenStatus').doc('status').set({ isOpen: true, startTime: '', endTime: '', updatedAt: new Date() });
            return res.json({ isOpen: true, startTime: '', endTime: '' });
        }
        const data = snap.data();
        res.json({ isOpen: data.isOpen, startTime: data.startTime || '', endTime: data.endTime || '' });
    } catch(err) {
        res.status(500).json({message: "Error fetching status."})
    }
});

adminRouter.post('/canteen-status', requireAdminOrManager, checkPermission('dashboard'), async (req, res) => {
    try {
        const { isOpen, startTime, endTime } = req.body;
        const updateData = { updatedAt: new Date() };
        if (isOpen !== undefined) {
            updateData.isOpen = isOpen;
        }
        if (startTime) {
            updateData.startTime = startTime;
        }
        if (endTime) {
            updateData.endTime = endTime;
        }
        if (typeof CanteenStatus !== 'undefined') {
            const status = await CanteenStatus.findOneAndUpdate({ singleton: 'status' }, { $set: updateData }, { new: true, upsert: true });
            return res.json(status);
        }

        // Firestore fallback: upsert the singleton doc
        const docRef = db.collection('canteenStatus').doc('status');
        await docRef.set(updateData, { merge: true });
        const updated = await docRef.get();
        return res.json({ isOpen: updated.data().isOpen, startTime: updated.data().startTime || '', endTime: updated.data().endTime || '', updatedAt: updated.data().updatedAt });
    } catch (err) { res.status(500).json({message: "Error updating status."})}
});

// -- Announcements --
adminRouter.get('/announcements', checkPermission('dashboard'), async (req, res) => {
    try {
        const announcements = await Announcement.find().sort({ postDate: -1 });
        res.json(announcements);
    } catch (err) { res.status(500).json({message: "Error fetching announcements."}) }
});

adminRouter.post('/announcements', requireAdminOrManager, checkPermission('dashboard'), async (req, res) => {
    try {
        const newAnn = new Announcement({ text: req.body.text });
        await newAnn.save();
        res.status(201).json(newAnn);
    } catch(err) { res.status(500).json({message: "Error creating announcement."}) }
});

// --- Site Policies API ---
// Public endpoint to fetch all policy pages (returns HTML strings for each page)
app.get('/api/public/policies', async (req, res) => {
    try {
        const doc = await db.collection('settings').doc('policies').get();
        if (doc.exists) {
            return res.json(doc.data());
        }

        // Fallback: read static HTML files from /public
        const files = {
            refund: path.join(__dirname, 'public', 'refund.html'),
            terms: path.join(__dirname, 'public', 'terms.html'),
            shipping: path.join(__dirname, 'public', 'shipping.html'),
            privacy: path.join(__dirname, 'public', 'privacy.html'),
            contact: path.join(__dirname, 'public', 'contact.html')
        };

        const result = {};
        for (const key of Object.keys(files)) {
            try {
                result[key] = await fs.promises.readFile(files[key], 'utf8');
            } catch (e) {
                result[key] = '';
            }
        }
        res.json(result);
    } catch (err) {
        console.error('Error fetching public policies:', err);
        res.status(500).json({ message: 'Could not fetch site policies.' });
    }
});

// Admin endpoint to update policies (stores in Firestore and updates static HTML files)
adminRouter.post('/policies', requireAdminOrManager, checkPermission('dashboard'), async (req, res) => {
    try {
        const payload = req.body || {};

        // Save to Firestore under settings/policies
        await db.collection('settings').doc('policies').set(payload, { merge: true });

        // Update static HTML files so public static routes reflect changes immediately
        const templates = {
            refund: (content) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Cancellation & Refund Policy — Vignan Canteen</title><link rel="stylesheet" href="/Css/index.css"></head><body><div class="container">${content}</div></body></html>`,
            terms: (content) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Terms & Conditions — Vignan Canteen</title><link rel="stylesheet" href="/Css/index.css"></head><body><div class="container">${content}</div></body></html>`,
            shipping: (content) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Shipping / Delivery Policy — Vignan Canteen</title><link rel="stylesheet" href="/Css/index.css"></head><body><div class="container">${content}</div></body></html>`,
            privacy: (content) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Privacy Policy — Vignan Canteen</title><link rel="stylesheet" href="/Css/index.css"></head><body><div class="container">${content}</div></body></html>`,
            contact: (content) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Contact Us — Vignan Canteen</title><link rel="stylesheet" href="/Css/index.css"></head><body><div class="container">${content}</div></body></html>`
        };

        const baseDir = path.join(__dirname, 'public');
        for (const key of Object.keys(templates)) {
            if (payload[key]) {
                const outPath = path.join(baseDir, `${key}.html`);
                const html = templates[key](payload[key]);
                try {
                    await fs.promises.writeFile(outPath, html, 'utf8');
                } catch (writeErr) {
                    console.warn(`Failed to write static file ${outPath}:`, writeErr);
                }
            }
        }

        res.json({ message: 'Policies updated successfully.' });
    } catch (err) {
        console.error('Error updating policies:', err);
        res.status(500).json({ message: 'Could not update policies.' });
    }
});

adminRouter.delete('/announcements/:id', requireAdminOrManager, checkPermission('dashboard'), async (req, res) => {
    try {
        const result = await Announcement.findByIdAndDelete(req.params.id);
        if(!result) return res.status(404).json({message: "Announcement not found."});
        res.status(204).send();
    } catch(err) { res.status(500).json({message: "Error deleting announcement."}) }
});

// -- Menu Management --
adminRouter.get('/menu-items', checkPermission('menu'), async (req, res) => {
    try {
        // Fetch all menu items from Firestore, including unavailable ones
        const snap = await db.collection('menuItems').get();
        let items = snap.docs.map(d => ({ _id: d.id, id: d.id, ...d.data() }));
        // Sort by category, then name (in-memory)
        items.sort((a, b) => {
            if (a.category === b.category) {
                return (a.name || '').localeCompare(b.name || '');
            }
            return (a.category || '').localeCompare(b.category || '');
        });
        res.json(items);
    } catch (error) {
        res.status(500).json({ message: 'Error fetching menu.' });
    }
});

adminRouter.post('/menu-items', requireAdminOrManager, checkPermission('menu'), async (req, res) => {
    try {
        const data = req.body;
        // Optionally validate required fields here
        data.createdAt = new Date();
        data.updatedAt = new Date();
        const docRef = await db.collection('menuItems').add(data);
        const newDoc = await docRef.get();
        res.status(201).json({ _id: docRef.id, id: docRef.id, ...newDoc.data() });
    } catch (error) {
        res.status(500).json({ message: 'Error adding menu item.' });
    }
});

adminRouter.put('/menu-items/:id', requireAdminOrManager, checkPermission('menu'), async (req, res) => {
    try {
        const { id } = req.params;
        const updateData = req.body;
        updateData.updatedAt = new Date();
        // Remove imageUrl if not present (optional)
        if (!updateData.imageUrl) {
            delete updateData.imageUrl;
        }
        const docRef = db.collection('menuItems').doc(id);
        const docSnap = await docRef.get();
        if (!docSnap.exists) {
            return res.status(404).json({ message: 'Menu item not found.' });
        }
        await docRef.update(updateData);
        const updatedDoc = await docRef.get();
        res.json({ _id: id, id, ...updatedDoc.data() });
    } catch (error) {
        console.error("Error updating menu item:", error);
        res.status(500).json({ message: 'Error updating menu item.' });
    }
});

adminRouter.delete('/menu-items/:id', requireAdminOrManager, checkPermission('menu'), async (req, res) => {
    try {
        const { id } = req.params;
        const docRef = db.collection('menuItems').doc(id);
        const docSnap = await docRef.get();
        if (!docSnap.exists) {
            return res.status(404).json({ message: 'Menu item not found.' });
        }
        await docRef.delete();
        res.status(204).send();
    } catch (error) {
        res.status(500).json({ message: 'Error deleting menu item.' });
    }
});

// -- Order Management --
adminRouter.get('/orders', checkPermission('orders'), async (req, res) => {
    try {
        const { date } = req.query;

        // Fetch orders from Firestore. Avoid server-side ordering that may require composite indexes.
        let snap;
        try {
            if (date) {
                const startDate = new Date(date);
                startDate.setHours(0, 0, 0, 0);
                const endDate = new Date(date);
                endDate.setHours(23, 59, 59, 999);
                snap = await db.collection('orders')
                    .where('orderDate', '>=', startDate)
                    .where('orderDate', '<=', endDate)
                    .get();
            } else {
                snap = await db.collection('orders').get();
            }
        } catch (err) {
            console.error('Error querying Firestore orders for admin:', err && err.stack ? err.stack : err);
            const message = (err && err.message) ? err.message : 'Could not fetch orders.';
            if (message.includes('requires an index') || (err && err.code === 9)) {
                console.warn('Admin orders query blocked by Firestore index requirement; returning empty list.');
                return res.json([]);
            }
            return res.status(500).json({ message });
        }

        let orders = snap.docs.map(d => ({ _id: d.id, id: d.id, ...d.data() }));
        // Filter out cart placeholder orders
        orders = orders.filter(o => o.status !== 'Cart');

        // Hydrate user fullName for each order by batching user lookups
        const userIds = Array.from(new Set(orders.map(o => o.userId).filter(Boolean)));
        const userMap = {};
        if (userIds.length) {
            const userDocs = await Promise.all(userIds.map(uid => db.collection('users').doc(uid).get()));
            userDocs.forEach(u => {
                if (u.exists) userMap[u.id] = u.data();
            });
        }

        const enriched = orders.map(o => ({
            ...o,
            user: userMap[o.userId] ? { fullName: userMap[o.userId].fullName, userId: userMap[o.userId].userId } : null
        }));

        // Sort by orderDate desc in-memory
        enriched.sort((a, b) => {
            const da = a.orderDate ? new Date(a.orderDate).getTime() : 0;
            const dbt = b.orderDate ? new Date(b.orderDate).getTime() : 0;
            return dbt - da;
        });

        res.json(enriched);
    } catch (error) {
        console.error('Error fetching admin orders (Firestore):', error && error.stack ? error.stack : error);
        res.status(500).json({ message: 'Error fetching orders.' });
    }
});

adminRouter.get('/orders/:id', checkPermission('orders'), async (req, res) => {
    try {
        const doc = await db.collection('orders').doc(req.params.id).get();
        if (!doc.exists) return res.status(404).json({ message: 'Order not found.' });
        const order = doc.data();

        // Attach user info
        let user = null;
        if (order.userId) {
            const userDoc = await db.collection('users').doc(order.userId).get();
            if (userDoc.exists) user = { fullName: userDoc.data().fullName, userId: userDoc.data().userId };
        }

        // Attach menu item details for each item if possible
        if (Array.isArray(order.items) && order.items.length) {
            const itemIds = order.items.map(i => i.menuItemId || i.menuItem).filter(Boolean);
            const uniqueIds = Array.from(new Set(itemIds));
            const itemMap = {};
            if (uniqueIds.length) {
                const itemDocs = await Promise.all(uniqueIds.map(id => db.collection('menuItems').doc(id).get()));
                itemDocs.forEach(d => { if (d.exists) itemMap[d.id] = d.data(); });
            }
            order.items = order.items.map(it => ({ ...it, menuItem: itemMap[it.menuItemId || it.menuItem] || null }));
        }

        order._id = doc.id;
        order.id = doc.id;
        order.user = user;
        res.json(order);
    } catch (error) {
        console.error('Error fetching admin order details (Firestore):', error && error.stack ? error.stack : error);
        res.status(500).json({ message: 'Error fetching order details.' });
    }
});

adminRouter.put('/orders/:id/status', requireOrderProcessor, checkPermission('orders'), async (req, res) => {
    try {
        const { status } = req.body;
        let orderRef = db.collection('orders').doc(req.params.id);
        let snap = await orderRef.get();

        // If direct doc lookup failed, try to resolve by human-friendly orderId field
        if (!snap.exists) {
            const providedId = req.params.id;
            console.warn(`[admin/orders/:id/status] Direct lookup failed for id=${providedId}. Trying fallback lookup by orderId field.`);
            const querySnap = await db.collection('orders').where('orderId', '==', providedId).limit(1).get();
            if (!querySnap.empty) {
                const doc = querySnap.docs[0];
                orderRef = db.collection('orders').doc(doc.id);
                snap = await orderRef.get();
                console.log(`[admin/orders/:id/status] Fallback matched docId=${doc.id} for orderId=${providedId}`);
            }
        }

        if (!snap.exists) {
            console.warn(`[admin/orders/:id/status] No order found for id or orderId=${req.params.id}`);
            return res.status(404).json({ message: 'Order not found' });
        }

        const order = snap.data();

        // Authorization: only admin or manager can cancel after processing
        if (status === 'Cancelled' && order.status !== 'Pending' && req.session.activeRole !== 'admin' && req.session.staffRole !== 'Manager') {
            return res.status(403).json({ message: 'Only Managers or Admins can cancel orders that are already Preparing or Ready.' });
        }

        // Generate OTP and QR when moving to Preparing/Ready if missing
        let updatedFields = { status };
        if (['Preparing', 'Ready'].includes(status) && !order.qrCodeDataUrl) {
            const otp = order.otp || Math.floor(1000 + Math.random() * 9000).toString();
            const qrData = JSON.stringify({ orderId: order.orderId, otp });
            try {
                const qrCodeDataUrl = await QRCode.toDataURL(qrData);
                updatedFields.qrCodeDataUrl = qrCodeDataUrl;
            } catch (e) {
                console.warn('Failed to generate QR code for order:', e && e.message ? e.message : e);
            }
            updatedFields.otp = otp;
        }

        updatedFields.updatedAt = new Date();

        await orderRef.update(updatedFields);

        // Create notification in Firestore
        try {
            let notifTitle = 'Order Status Update';
            let notifMessage = `Your order #${order.orderId} has been marked as ${status}.`;
            let notifType = 'order';

            if (status === 'Ready') {
                notifMessage = `Your order #${order.orderId} is ready for pickup! Your OTP is ${updatedFields.otp || order.otp}.`;
            } else if (status === 'Delivered') {
                notifTitle = 'Order Delivered!';
                notifMessage = `Your order #${order.orderId} has been successfully delivered. Enjoy your meal!`;
                notifType = 'delivered';
            } else if (status === 'Cancelled') {
                notifMessage = `Your order #${order.orderId} has unfortunately been cancelled.`;
            }

            await db.collection('notifications').add({
                userId: order.userId || null,
                orderId: req.params.id,
                title: notifTitle,
                message: notifMessage,
                type: notifType,
                isRead: false,
                createdAt: new Date()
            });
        } catch (notifErr) {
            console.warn('Failed to create notification document:', notifErr && notifErr.message ? notifErr.message : notifErr);
        }

        // Return the updated order to the client
        const updatedSnap = await orderRef.get();
        const updatedOrder = updatedSnap.exists ? { id: updatedSnap.id, ...updatedSnap.data() } : null;

        res.json({ message: 'Status updated', order: updatedOrder });
    } catch (error) {
        console.error('Error updating order status (Firestore):', error && error.stack ? error.stack : error);
        res.status(500).json({ message: 'Error updating status.' });
    }
});

adminRouter.post('/orders/:id/verify-otp', requireOrderProcessor, checkPermission('orders'), async (req, res) => {
    try {
        const { id } = req.params;
        const { otp } = req.body;

        const orderRef = db.collection('orders').doc(id);
        const snap = await orderRef.get();
        if (!snap.exists) return res.status(404).json({ message: 'Order not found.' });

        const order = snap.data();
        if (order.status !== 'Ready') return res.status(400).json({ message: 'Order is not ready for delivery.' });
        if (order.otp !== otp) return res.status(400).json({ message: 'Incorrect OTP. Please try again.' });

        await orderRef.update({ status: 'Delivered', deliveredAt: new Date(), updatedAt: new Date() });

        // create notification doc
        try {
            await db.collection('notifications').add({
                userId: order.userId || null,
                orderId: id,
                title: 'Order Delivered!',
                message: `Your order #${order.orderId || id} was successfully delivered. Enjoy your meal!`,
                type: 'delivered',
                isRead: false,
                createdAt: new Date()
            });
        } catch (notifErr) {
            console.warn('Failed to create notification (verify-otp):', notifErr && notifErr.message ? notifErr.message : notifErr);
        }

        res.json({ message: `Order #${order.orderId || id} successfully marked as Delivered.` });
    } catch (error) {
        console.error('OTP Verification Error:', error && error.stack ? error.stack : error);
        res.status(500).json({ message: 'Server error during OTP verification.' });
    }
});

adminRouter.post('/orders/verify-qr', requireOrderProcessor, checkPermission('orders'), async (req, res) => {
    try {
        const { orderId, otp } = req.body;
        if (!orderId || !otp) return res.status(400).json({ message: 'Invalid QR data.' });

        const querySnap = await db.collection('orders').where('orderId', '==', orderId).limit(1).get();
        if (querySnap.empty) return res.status(404).json({ message: 'Order not found from QR code.' });

        const doc = querySnap.docs[0];
        const order = doc.data();
        const docId = doc.id;

        if (order.status !== 'Ready') return res.status(400).json({ message: `Order #${order.orderId} is not ready (Status: ${order.status}).` });
        if (order.otp !== otp) return res.status(400).json({ message: 'OTP mismatch. QR code may be old or invalid.' });

        // Hydrate user info
        let user = null;
        if (order.userId) {
            const u = await db.collection('users').doc(order.userId).get();
            if (u.exists) user = { fullName: u.data().fullName, userId: u.data().userId };
        }

        // Hydrate menu items
        if (Array.isArray(order.items) && order.items.length) {
            const ids = Array.from(new Set(order.items.map(it => it.menuItemId).filter(Boolean)));
            const itemMap = {};
            if (ids.length) {
                const docs = await Promise.all(ids.map(id => db.collection('menuItems').doc(id).get()));
                docs.forEach(d => { if (d.exists) itemMap[d.id] = d.data(); });
            }
            order.items = order.items.map(it => ({ ...it, menuItem: itemMap[it.menuItemId] || (it.menuItem && typeof it.menuItem === 'object' ? it.menuItem : (it.name ? { name: it.name } : null)) }));
        } else {
            order.items = [];
        }

        order._id = docId;
        order.id = docId;
        order.user = user;

        res.json(order);
    } catch (error) {
        console.error('QR Verification Error:', error && error.stack ? error.stack : error);
        res.status(500).json({ message: error.message || 'Server error during QR verification.' });
    }
});

// -- Staff Management --
adminRouter.get('/staff', requireAdminOrManager, checkPermission('staff'), async (req, res) => {
    try {
        const snap = await db.collection('users').where('roles', 'array-contains', 'employee').get();
        const staffMembers = snap.docs.map(d => {
            const data = d.data();
            data._id = d.id;
            delete data.password;
            delete data.coupons;
            return data;
        });
        res.json(staffMembers);
    } catch (error) { console.error('Error fetching staff (Firestore):', error); res.status(500).json({ message: 'Error fetching staff.' }) }
});

adminRouter.post('/staff', requireAdminOrManager, checkPermission('staff'), async (req, res) => {
    try {
        const { staffId, name, email, password, contact, role, allowedSections } = req.body;

        if (!staffId || !name || !email || !password || !contact || !role) {
            return res.status(400).json({ message: 'Staff ID, Name, Email, Password, Contact, and Role are required.' });
        }

        // Check existing by userId or email
        const existingById = await db.collection('users').where('userId', '==', staffId).limit(1).get();
        const existingByEmail = await db.collection('users').where('email', '==', email).limit(1).get();
        if (!existingById.empty || !existingByEmail.empty) {
            return res.status(400).json({ message: 'A user with this Staff ID or Email already exists.' });
        }

        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(password, salt);

        const newStaff = {
            fullName: name,
            userId: staffId,
            email,
            password: hashedPassword,
            phone: contact,
            roles: ['employee'],
            staffDetails: {
                role: role,
                allowedSections: Array.isArray(allowedSections) ? allowedSections : []
            },
            createdAt: new Date()
        };

        const docRef = await db.collection('users').add(newStaff);
        const created = (await docRef.get()).data();
        created._id = docRef.id;
        delete created.password;
        res.status(201).json(created);

    } catch (error) {
        console.error('Add Staff Error (Firestore):', error && error.stack ? error.stack : error);
        res.status(500).json({ message: 'Error adding staff member.' });
    }
});

adminRouter.put('/staff/:id', requireAdminOrManager, checkPermission('staff'), async (req, res) => {
    try {
        const { id } = req.params;
        const { name, email, contact, role, password, allowedSections } = req.body;

        const docRef = db.collection('users').doc(id);
        const snap = await docRef.get();
        if (!snap.exists) return res.status(404).json({ message: 'Staff member not found.' });

        const updateData = {
            fullName: name,
            email,
            phone: contact,
            'staffDetails.role': role,
            'staffDetails.allowedSections': Array.isArray(allowedSections) ? allowedSections : [],
            updatedAt: new Date()
        };

        if (password) {
            const salt = await bcrypt.genSalt(10);
            updateData.password = await bcrypt.hash(password, salt);
        }

        await docRef.update(updateData);
        const updated = (await docRef.get()).data();
        updated._id = docRef.id;
        delete updated.password;
        res.json(updated);
    } catch (error) {
        console.error('Update Staff Error (Firestore):', error && error.stack ? error.stack : error);
        res.status(500).json({ message: 'Error updating staff member.' });
    }
});

adminRouter.delete('/staff/:id', requireAdminOrManager, checkPermission('staff'), async (req, res) => {
    try {
        const docRef = db.collection('users').doc(req.params.id);
        const snap = await docRef.get();
        if (!snap.exists) return res.status(404).json({ message: 'Staff member not found.' });
        await docRef.delete();
        res.status(204).send();
    } catch (error) {
        console.error('Error deleting staff member (Firestore):', error && error.stack ? error.stack : error);
        res.status(500).json({ message: 'Error deleting staff member.' });
    }
});

// -- Faculty Management --
adminRouter.get('/faculty', requireAdminOrManager, checkPermission('faculty'), async (req, res) => {
    try {
        const snap = await db.collection('users').where('roles', 'array-contains', 'faculty').get();
        const facultyMembers = snap.docs.map(d => {
            const data = d.data(); data._id = d.id; delete data.password; delete data.coupons; return data;
        });
        res.json(facultyMembers);
    } catch (error) { 
        console.error('Error fetching faculty (Firestore):', error);
        res.status(500).json({ message: 'Error fetching faculty.' });
    }
});

adminRouter.post('/faculty', requireAdminOrManager, checkPermission('faculty'), async (req, res) => {
    try {
        const { facultyId, name, email, password, contact, department, status } = req.body;

        if (!facultyId || !name || !email || !password || !contact || !department) {
            return res.status(400).json({ message: 'Faculty ID, Name, Email, Password, Contact, and Department are required.' });
        }

        const existingById = await db.collection('users').where('userId', '==', facultyId).limit(1).get();
        const existingByEmail = await db.collection('users').where('email', '==', email).limit(1).get();
        if (!existingById.empty || !existingByEmail.empty) return res.status(400).json({ message: 'A user with this Faculty ID or Email already exists.' });

        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(password, salt);

        const newFaculty = {
            fullName: name,
            userId: facultyId,
            email,
            password: hashedPassword,
            phone: contact,
            roles: ['faculty'],
            facultyDetails: {
                department: department,
                status: status || 'active',
                totalOrders: 0,
                totalSpent: 0
            },
            createdAt: new Date()
        };

        const docRef = await db.collection('users').add(newFaculty);
        const created = (await docRef.get()).data(); created._id = docRef.id; delete created.password;
        res.status(201).json(created);

    } catch (error) {
        console.error('Add Faculty Error (Firestore):', error && error.stack ? error.stack : error);
        res.status(500).json({ message: 'Error adding faculty member.' });
    }
});

adminRouter.put('/faculty/:id', requireAdminOrManager, checkPermission('faculty'), async (req, res) => {
    try {
        const { id } = req.params;
        const { name, email, contact, department, status, password } = req.body;

        const docRef = db.collection('users').doc(id);
        const snap = await docRef.get();
        if (!snap.exists) return res.status(404).json({ message: 'Faculty member not found.' });

        const updateData = {
            fullName: name,
            email,
            phone: contact,
            'facultyDetails.department': department,
            'facultyDetails.status': status,
            updatedAt: new Date()
        };

        if (password) {
            const salt = await bcrypt.genSalt(10);
            updateData.password = await bcrypt.hash(password, salt);
        }

        await docRef.update(updateData);
        const updated = (await docRef.get()).data(); updated._id = docRef.id; delete updated.password;
        res.json(updated);
    } catch (error) {
        console.error('Update Faculty Error (Firestore):', error && error.stack ? error.stack : error);
        res.status(500).json({ message: 'Error updating faculty member.' });
    }
});

adminRouter.delete('/faculty/:id', requireAdminOrManager, checkPermission('faculty'), async (req, res) => {
    try {
        const docRef = db.collection('users').doc(req.params.id);
        const snap = await docRef.get();
        if (!snap.exists) return res.status(404).json({ message: 'Faculty member not found.' });
        await docRef.delete();
        res.status(204).send();
    } catch (error) {
        console.error('Error deleting faculty member (Firestore):', error && error.stack ? error.stack : error);
        res.status(500).json({ message: 'Error deleting faculty member.' });
    }
});

// -- User Management --
adminRouter.get('/users', requireAdminOrManager, checkPermission('users'), async (req, res) => {
    try {
        const usersWithSpent = await User.aggregate([
            {
                $match: {
                    roles: { $ne: 'admin' }
                }
            },
            {
                $lookup: {
                    from: 'orders',
                    localField: '_id',
                    foreignField: 'user',
                    as: 'userOrders'
                }
            },
            {
                $addFields: {
                    totalSpent: {
                        $sum: {
                            $map: {
                                input: {
                                    $filter: {
                                        input: '$userOrders',
                                        as: 'order',
                                        cond: { $eq: ['$$order.status', 'Delivered'] }
                                    }
                                },
                                as: 'filteredOrder',
                                in: '$$filteredOrder.finalAmount'
                            }
                        }
                    }
                }
            },
            {
                $project: {
                    password: 0,
                    coupons: 0,
                    userOrders: 0,
                    creditCard: 0,
                    upiId: 0
                }
            }
        ]);

        res.json(usersWithSpent);

    } catch (error) {
        console.error("Error fetching users with total spent:", error);
        res.status(500).json({ message: 'Error fetching users.' });
    }
});

adminRouter.get('/users/:id/orders', requireAdminOrManager, checkPermission('users'), async (req, res) => {
    try {
        const orders = await Order.find({ user: req.params.id, status: { $ne: 'Cart' }})
            .sort({ orderDate: -1 });
        res.json(orders);
    } catch (error) {
        res.status(500).json({ message: 'Error fetching user order history.' });
    }
});

// -- Feedback --
adminRouter.get('/feedback', requireAdminOrManager, checkPermission('feedback'), async (req, res) => {
    try {
        // Fetch all orders with a review.rating from Firestore
        const snap = await db.collection('orders').where('review.rating', '>=', 0).get();
        let reviewedOrders = snap.docs.map(d => ({ _id: d.id, id: d.id, ...d.data() }));
        // Hydrate user info
        const userIds = Array.from(new Set(reviewedOrders.map(o => o.userId).filter(Boolean)));
        const userMap = {};
        if (userIds.length) {
            const userDocs = await Promise.all(userIds.map(uid => db.collection('users').doc(uid).get()));
            userDocs.forEach(u => { if (u.exists) userMap[u.id] = u.data(); });
        }
        reviewedOrders = reviewedOrders.map(o => ({
            ...o,
            user: userMap[o.userId] ? { fullName: userMap[o.userId].fullName, userId: userMap[o.userId].userId } : null
        }));
        // Sort by review.date descending
        reviewedOrders.sort((a, b) => {
            const da = a.review && a.review.date ? new Date(a.review.date).getTime() : 0;
            const dbt = b.review && b.review.date ? new Date(b.review.date).getTime() : 0;
            return dbt - da;
        });
        res.json(reviewedOrders);
    } catch (error) {
        res.status(500).json({ message: 'Error fetching feedback.' });
    }
});

// Mount the admin router
app.use('/api/admin', adminRouter);

// --- Public Canteen Status Check ---
app.get('/api/public/canteen-status', async (req, res) => {
    try {
        const isOpen = await isCanteenCurrentlyOpen();
        const statusDoc = await CanteenStatus.findOne({ singleton: 'status' });

        res.json({
            isOpen,
            schedule: {
                startTime: statusDoc?.startTime || '09:00',
                endTime: statusDoc?.endTime || '17:00'
            },
            manualOverride: statusDoc?.isOpen !== undefined ? statusDoc.isOpen : true
        });
    } catch (err) {
        console.error("Error fetching public canteen status:", err);
        res.json({ isOpen: true });
    }
});

// --- Auto-close orders interval ---
setInterval(async () => {
    try {
        const isOpen = await isCanteenCurrentlyOpen();
        if (!isOpen) {
            const thirtyMinutesAgo = new Date(Date.now() - 30 * 60 * 1000);
            const result = await Order.updateMany(
                {
                    status: 'Pending',
                    orderDate: { $lt: thirtyMinutesAgo }
                },
                {
                    status: 'Cancelled',
                    $set: {
                        'review.comment': 'Auto-cancelled: Canteen closed or order timed out',
                        'review.date': new Date()
                    }
                }
            );

            if (result.modifiedCount > 0) {
                console.log(`Auto-cancelled ${result.modifiedCount} pending orders.`);
            }
        }
    } catch (error) {
        console.error('Error in auto-close interval:', error);
    }
}, 5 * 60 * 1000);

// --- Server Start ---
app.listen(PORT, async () => {
    console.log(`🚀 Server is live and running on http://localhost:${PORT}`);
    if (process.env.NGROK_AUTHTOKEN) {
        try {
            const listener = await ngrok.connect({
                addr: PORT,
                authtoken: process.env.NGROK_AUTHTOKEN
            });
            console.log(`🌐 Ngrok tunnel active at: ${listener.url()}`);
        } catch (err) {
            console.error('Failed to start ngrok tunnel:', err);
        }
    } else {
        console.warn('⚠️ NGROK_AUTHTOKEN not found in .env file. Ngrok tunnel will not be created.');
    }
    // Ensure a default admin user exists on first startup (creates ADMIN2510 if missing)
    try {
        await createDefaultAdmin();
    } catch (err) {
        console.error('Failed to create default admin at startup:', err && err.stack ? err.stack : err);
    }
});
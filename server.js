require('dotenv').config({ quiet: true });
const express = require('express');
const mongoose = require('mongoose');
const session = require('express-session');
const cron = require('node-cron');
const bcrypt = require('bcrypt');
const nodemailer = require('nodemailer');

const app = express();
const MONGO_URI = 'mongodb://127.0.0.1:27017/digitalVault';

app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(express.static('public'));

app.use(session({
    secret: 'secret-key',
    resave: false,
    saveUninitialized: false
}));

mongoose.connect(MONGO_URI)
    .then(() => console.log("MongoDB Connected"))
    .catch(err => console.log(err));

// ================= MAILER =================
let transporter;
nodemailer.createTestAccount((err, account) => {
    if (err) {
        console.error('Failed to create a testing account. ' + err.message);
        return;
    }
    transporter = nodemailer.createTransport({
        host: account.smtp.host,
        port: account.smtp.port,
        secure: account.smtp.secure,
        auth: {
            user: account.user,
            pass: account.pass
        }
    });
});

async function sendEmail(to, subject, text, html) {
    if (!transporter) return;
    try {
        let info = await transporter.sendMail({
            from: '"Digital Afterlife Vault" <no-reply@digitalvault.com>',
            to,
            subject,
            text,
            html
        });
        // Email sent
    } catch (err) {
        console.error("Error sending email", err);
    }
}

// ================= SCHEMAS =================

const logSchema = new mongoose.Schema({
    action: String,
    details: String,
    timestamp: { type: Date, default: Date.now }
});
const Log = mongoose.model('Log', logSchema);

const userSchema = new mongoose.Schema({
    username: { type: String, unique: true },
    email: String,
    password: String,
    lastLogin: { type: Date, default: Date.now },
    inactivityLimit: { type: Number, default: 60 },
    triggerState: { type: String, enum: ['active', 'warning', 'triggered'], default: 'active' },
    warningSentAt: { type: Date, default: null }
});
const User = mongoose.model('User', userSchema);

const executorSchema = new mongoose.Schema({
    name: String,
    email: String,
    accessCode: String,
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }
});
const Executor = mongoose.model('Executor', executorSchema);

const vaultSchema = new mongoose.Schema({
    category: String,
    title: String,
    data: Object,
    executor: { type: mongoose.Schema.Types.ObjectId, ref: 'Executor' },
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    createdAt: { type: Date, default: Date.now }
});
const Vault = mongoose.model('Vault', vaultSchema);

// ================= AUTH =================

function isUserAuth(req, res, next) {
    if (!req.session.userId) return res.redirect('/');
    next();
}

function isExecutorAuth(req, res, next) {
    if (!req.session.executorId) return res.redirect('/executor-login');
    next();
}

// ================= USER ROUTES =================

app.get('/', (req, res) => res.sendFile(__dirname + '/login.html'));
app.get('/register', (req, res) => res.sendFile(__dirname + '/register.html'));

app.post('/register', async (req, res) => {
    const { username, email, password } = req.body;
    const hashedPassword = await bcrypt.hash(password, 10);
    await User.create({ username, email, password: hashedPassword });
    res.redirect('/');
});

app.post('/login', async (req, res) => {
    const { username, password } = req.body;
    // Search by both username and email
    const user = await User.findOne({
        $or: [{ username: username }, { email: username }]
    });

    if (!user) return res.send("Invalid username or password");

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) return res.send("Invalid username or password");

    user.lastLogin = new Date();

    if (user.triggerState !== 'active') {
        user.triggerState = 'active';
        user.warningSentAt = null;
    }
    await user.save();

    req.session.userId = user._id;
    res.redirect('/dashboard');
});

app.get('/dashboard', isUserAuth, (req, res) => {
    res.sendFile(__dirname + '/dashboard.html');
});

app.get('/api/dashboard', isUserAuth, async (req, res) => {
    const user = await User.findById(req.session.userId);

    const executors = await Executor.find({ user: user._id });
    const vaults = await Vault.find({ user: user._id }).populate('executor');

    res.json({ executors, vaults, inactivityLimit: user.inactivityLimit });
});

// ================= EXECUTOR LOGIN =================

app.get('/executor-login', (req, res) => {
    res.sendFile(__dirname + '/executor-login.html');
});

app.post('/executor-login', async (req, res) => {
    const { email, accessCode } = req.body;

    const executor = await Executor.findOne({ email, accessCode }).populate('user');

    if (!executor) return res.send("Invalid email or access code");

    if (executor.user.triggerState !== 'triggered') {
        return res.send("Access not granted yet");
    }

    await Log.create({
        action: "EXECUTOR_LOGIN",
        details: `${executor.email} logged in for user ${executor.user.username}`
    });

    req.session.executorId = executor._id;
    res.redirect('/executor-dashboard');
});

// ================= EXECUTOR DASHBOARD =================

app.get('/executor-dashboard', isExecutorAuth, (req, res) => {
    res.sendFile(__dirname + '/executor-dashboard.html');
});

app.get('/api/executor-data', isExecutorAuth, async (req, res) => {
    const executor = await Executor.findById(req.session.executorId);

    const vaults = await Vault.find({ executor: executor._id });

    res.json({ vaults });
});

// ================= CRUD =================

app.post('/add-executor', isUserAuth, async (req, res) => {
    const accessCode = Math.random().toString(36).substring(2, 10).toUpperCase(); // 8 char alphanumeric
    await Executor.create({
        ...req.body,
        accessCode,
        user: req.session.userId
    });
    res.redirect('/dashboard');
});

app.post('/add-vault', isUserAuth, async (req, res) => {
    try {
        const { category, title, executorId, ...data } = req.body;
        if (!category || !title) {
            return res.send("Category and Title required");
        }

        for (let key in data) {
            if (data[key] === "") delete data[key];
        }

        const requiredFieldsMap = {
            "Financial Information": ["Bank Name", "Account Holder Name", "Account Number", "IFSC Code"],
            "Policies & Legal Documents": ["Document Type", "Provider Name", "Policy Number / ID Number", "Issue Date", "Expiry Date"],
            "Credentials": ["Platform", "Username / Email", "Password"],
            "Personal Messages": ["Message Content"],
            "Other / Custom Info": []
        };
        const requiredFields = requiredFieldsMap[category] || [];
        for (let f of requiredFields) {
            if (!data[f]) return res.send(`Field ${f} is required`);
        }

        let finalExecutorId = executorId || null;

        await Vault.create({
            category,
            title,
            data,
            executor: finalExecutorId,
            user: req.session.userId
        });
        res.redirect('/dashboard');
    } catch (err) {
        console.log(err);
        res.send("Error adding vault entry");
    }
});

app.post('/delete-executor', isUserAuth, async (req, res) => {
    await Executor.deleteOne({ _id: req.body.id, user: req.session.userId });
    await Vault.updateMany({ executor: req.body.id }, { executor: null });
    res.redirect('/dashboard');
});

app.post('/delete-vault', isUserAuth, async (req, res) => {
    await Vault.deleteOne({ _id: req.body.id, user: req.session.userId });
    res.redirect('/dashboard');
});

app.get('/logout', (req, res) => {
    req.session.destroy();
    res.redirect('/');
});

// ================= INACTIVITY =================

app.post('/update-inactivity', isUserAuth, async (req, res) => {
    await User.findByIdAndUpdate(req.session.userId, {
        inactivityLimit: req.body.days,
        triggerState: 'active',
        warningSentAt: null
    });
    res.redirect('/dashboard');
});

cron.schedule('0 * * * *', async () => { // Run hourly to check for exact conditions
    // Phase 1: Check for active users expiring
    const activeUsers = await User.find({ triggerState: 'active' });
    for (let user of activeUsers) {
        const diffDays = (Date.now() - user.lastLogin) / (1000 * 60 * 60 * 24);

        if (diffDays > user.inactivityLimit) {
            user.triggerState = 'warning';
            user.warningSentAt = new Date();
            await user.save();

            await Log.create({ action: "WARNING_TRIGGERED", details: `${user.username} entering 7-day grace period` });

            await sendEmail(
                user.email,
                "Action Required: Digital Afterlife Vault Warning",
                `Your Digital Vault is inactive. Log in within 7 days.`,
                `<h3>Digital Afterlife Vault Warning</h3><p>Your account exceeded its inactivity limit. If you don't log in within <strong>7 days</strong>, your safe data will go to your executors.</p>`
            );
        }
    }

    // Phase 2: Check for warning users exceeding 7 days
    const warningUsers = await User.find({ triggerState: 'warning' });
    for (let user of warningUsers) {
        const graceDiff = (Date.now() - user.warningSentAt) / (1000 * 60 * 60 * 24);

        if (graceDiff > 7) {
            user.triggerState = 'triggered';
            await user.save();

            await Log.create({ action: "DATA_RELEASED", details: `${user.username}'s grace period ended. Data released.` });

            const executors = await Executor.find({ user: user._id });
            for (let executor of executors) {
                await sendEmail(
                    executor.email,
                    "Access Granted: Digital Afterlife Vault",
                    `${user.username} released their digital vault to you.`,
                    `<h3>Digital Afterlife Vault Access</h3><p>${user.username} has entrusted you with their documents.</p>`
                );
            }
        }
    }
});

app.listen(3000, () => console.log("Running on http://localhost:3000"));
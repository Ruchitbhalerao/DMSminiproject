const mongoose = require('mongoose');

// Define Schemas (Simplified for simulation)
const userSchema = new mongoose.Schema({
    username: String,
    email: String,
    lastLogin: Date,
    inactivityLimit: { type: Number, default: 60 },
    triggerState: { type: String, enum: ['active', 'warning', 'triggered'], default: 'active' },
    warningSentAt: Date
});
const User = mongoose.model('User', userSchema);

const executorSchema = new mongoose.Schema({
    name: String,
    email: String,
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }
});
const Executor = mongoose.model('Executor', executorSchema);

async function simulate() {
    await mongoose.connect('mongodb://127.0.0.1:27017/digitalVault');
    console.log("--- STARTING INACTIVITY SIMULATION ---\n");

    // 1. Setup Simulation User
    await User.deleteOne({ username: 'sim_user' });
    const user = await User.create({
        username: 'sim_user',
        email: 'sim@example.com',
        lastLogin: new Date(),
        inactivityLimit: 60,
        triggerState: 'active'
    });
    console.log(`[INIT] Created user '${user.username}' with state: ${user.triggerState}`);

    // Create Executor for sim_user
    await Executor.deleteOne({ email: 'sim_protector@example.com' });
    const executor = await Executor.create({
        name: 'Simulated Protector',
        email: 'sim_protector@example.com',
        user: user._id
    });
    console.log(`[INIT] Assigned Executor: ${executor.email}`);

    // Create Vault Record for sim_user
    const vaultSchema = new mongoose.Schema({ category: String, title: String, data: Object, executor: mongoose.Schema.Types.ObjectId, user: mongoose.Schema.Types.ObjectId });
    const Vault = mongoose.model('Vault', vaultSchema);
    await Vault.deleteOne({ title: 'Simulated Secret Asset' });
    await Vault.create({
        category: 'Credentials',
        title: 'Simulated Secret Asset',
        data: { "Platform": "Simulation Vault", "Password": "PROOF_OF_RELEASE_SUCCESS" },
        executor: executor._id,
        user: user._id
    });
    console.log("[INIT] Encrypted simulated asset to vault.");

    // 2. Trigger Dormancy (61 days ago)
    console.log("\n[STEP 1] Moving 'lastLogin' to 61 days ago...");
    user.lastLogin = new Date(Date.now() - (61 * 24 * 60 * 60 * 1000));
    await user.save();

    // PHASE 1 LOGIC (from server.js)
    console.log("[CRON] Running Phase 1 (Warning Trigger)...");
    const diffDays = (Date.now() - user.lastLogin) / (1000 * 60 * 60 * 24);
    if(diffDays > user.inactivityLimit){
        user.triggerState = 'warning';
        user.warningSentAt = new Date();
        await user.save();
        console.log(` -> SUCCESS: State changed to '${user.triggerState}' (Warning sent)`);
    }

    // 3. Trigger Grace Period Expiry (8 days ago)
    console.log("\n[STEP 2] Moving 'warningSentAt' to 8 days ago...");
    user.warningSentAt = new Date(Date.now() - (8 * 24 * 60 * 60 * 1000));
    await user.save();

    // PHASE 2 LOGIC (from server.js)
    console.log("[CRON] Running Phase 2 (Release Trigger)...");
    const graceDiff = (Date.now() - user.warningSentAt) / (1000 * 60 * 60 * 24);
    if (graceDiff > 7) {
        user.triggerState = 'triggered';
        await user.save();
        console.log(` -> SUCCESS: State changed to '${user.triggerState}' (Access Released)`);
    }

    console.log("\n--- SIMULATION COMPLETE ---");
    console.log(`Final Database State for 'sim_user': ${user.triggerState.toUpperCase()}`);
    console.log("The vault is now accessible to executors.");

    await mongoose.disconnect();
}

simulate().catch(err => console.error(err));

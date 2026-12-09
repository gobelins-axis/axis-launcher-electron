// Vendor
const fs = require('fs');
const path = require('path');
const cron = require('node-cron');
const admin = require('firebase-admin');
const { initializeApp, getApps } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');

// Firebase service account: optional and never committed. Without it the launcher
// runs normally but cannot create the token needed to post leaderboard scores.
const SERVICE_ACCOUNT_PATH = path.join(__dirname, '../../firebase-service-account.json');

const REFRESH_TOKEN_RATE = 10; // Minutes

class FirebaseAuthentificator {
    constructor() {
        // Setup
        this._token = null;
        this._auth = null;

        const serviceAccount = this._loadServiceAccount();
        if (serviceAccount) {
            try {
                this._config = {
                    credential: admin.credential.cert(serviceAccount),
                    databaseURL: 'https://gobelins-axis-default-rtdb.europe-west1.firebasedatabase.app',
                };
                this._auth = this._setupAuth();
            } catch (error) {
                console.warn(`[FirebaseAuthentificator] Invalid service account, leaderboard posting disabled: ${error.message}`);
                this._auth = null;
            }
        }

        this._bindAll();
    }

    /**
     * Getters
     */
    get token() {
        return this._token;
    }

    get isEnabled() {
        return !!this._auth;
    }

    /**
     * Public
     */
    start() {
        if (!this.isEnabled) return;

        this._createCustomToken().then(this._tokenCreatedHandler, this._tokenErrorHandler);

        cron.schedule(`*/${REFRESH_TOKEN_RATE} * * * *`, () => {
            this._createCustomToken().then(this._tokenCreatedHandler, this._tokenErrorHandler);
        });
    }

    /**
     * Private
     */
    _loadServiceAccount() {
        if (!fs.existsSync(SERVICE_ACCOUNT_PATH)) {
            console.warn('[FirebaseAuthentificator] firebase-service-account.json not found, leaderboard posting disabled');
            return null;
        }

        try {
            return JSON.parse(fs.readFileSync(SERVICE_ACCOUNT_PATH, 'utf8'));
        } catch (error) {
            console.warn(`[FirebaseAuthentificator] Unreadable firebase-service-account.json, leaderboard posting disabled: ${error.message}`);
            return null;
        }
    }

    _setupAuth() {
        const apps = getApps();
        const firebaseApp = !apps.length ? initializeApp(this._config) : apps[0];
        const auth = getAuth(firebaseApp);
        return auth;
    }

    _createCustomToken() {
        const uid = 'axis-machine';
        return this._auth.createCustomToken(uid, { superuser: true });
    }

    _bindAll() {
        this._tokenCreatedHandler = this._tokenCreatedHandler.bind(this);
        this._tokenErrorHandler = this._tokenErrorHandler.bind(this);
    }

    _tokenCreatedHandler(token) {
        this._token = token;
    }

    _tokenErrorHandler(error) {
        console.warn(`[FirebaseAuthentificator] Unable to create token: ${error.message}`);
    }
}

module.exports = FirebaseAuthentificator;

const crypto = require('crypto')
const mongoose = require('mongoose')
const User = require('../models/user.model')
const bcrypt = require('bcrypt')
const jwt = require("jsonwebtoken");
const { OAuth2Client } = require('google-auth-library')
const { sendPasswordChangedAlert, sendPasswordResetEmail } = require('../utils/email.util')

const BCRYPT_SALT_ROUNDS = 12;
const PASSWORD_MIN_BYTES = 8;
const PASSWORD_MAX_BYTES = 72;
const PASSWORD_COMPLEXITY_REGEX = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RESET_TOKEN_TTL_MS = 15 * 60 * 1000; // 15 minutes
// Precomputed dummy bcrypt hash (cost 12) for constant-time missing-user login checks
const DUMMY_PASSWORD_HASH = "$2b$12$CwTycUXWue0Thq9StjUM0uJ8u1uC1j7w1bL5V6bR7zG9kX0yM2qSa";

const getFrontendBaseUrl = () => {
    const raw = process.env.FRONTEND_URL || (process.env.CLIENT_ORIGINS || "").split(",")[0] || "";
    return raw.trim().replace(/\/$/, "");
};

const googleClient = new OAuth2Client(
    process.env.GOOGLE_CLIENT_ID
)

const generateToken = (user) => {
    return jwt.sign(
        {
            id: user._id,
            tokenVersion: user.tokenVersion ?? 0
        },
        process.env.JWT_SECRET,
        {
            expiresIn: process.env.JWT_EXPIRES_IN
        }
    );
};

const sendTokenResponse = (user, statusCode, res) => {
    const token = generateToken(user);
    const { exp } = jwt.decode(token); // cookie expiry always matches the JWT
    const expiresAt = new Date(exp * 1000)
    return res
        .status(statusCode)
        .cookie("token", token, {
            expires: expiresAt,
            httpOnly: true,
            secure: process.env.NODE_ENV === "production",
            sameSite: process.env.NODE_ENV === "production" ? "none" : "lax",
            path: "/"
        })
        .json({
            success: true,
            token,
            user: {
                id: user._id,
                name: user.name,
                email: user.email,
                role: user.role,
                authProvider: user.authProvider
            }
        });    
};


const signUp = async (req, res) => {
    try {
        const { name, email, password } = req.body || {};
        if (!name || !email || !password) {
            return res.status(400).json({
                success: false,
                message: "Please provide name, email and password"
            })
        }
        if (typeof name !== "string" || typeof email !== "string" || typeof password !== "string") {
            return res.status(400).json({ success: false, message: "Invalid name, email, or password format" });
        }

        const normalizedName = name.trim();
        const normalizedEmail = email.toLowerCase().trim();
        if (!normalizedName || !EMAIL_REGEX.test(normalizedEmail)) {
            return res.status(400).json({
                success: false,
                message: "Please provide a valid name and email address"
            });
        }

        const passwordBytes = Buffer.byteLength(password, "utf8");
        if (passwordBytes < PASSWORD_MIN_BYTES || passwordBytes > PASSWORD_MAX_BYTES) {
            return res.status(400).json({
                success: false,
                message: "Password must be between 8 and 72 bytes"
            });
        }
        if (!PASSWORD_COMPLEXITY_REGEX.test(password)) {
            return res.status(400).json({
                success: false,
                message: "Password must contain at least one uppercase letter, one lowercase letter, and one number"
            });
        }

        const existingUser = await User.findOne({ email: normalizedEmail })
        if (existingUser) {
            return res.status(409).json({
                success: false,
                message: "This email already registered"
            })
        }
        const hashedPassword = await bcrypt.hash(password, BCRYPT_SALT_ROUNDS)
        const user = await User.create({
            name: normalizedName,
            email: normalizedEmail,
            password: hashedPassword,
            role: 'user',
            authProvider: 'local'
        })
        return res.status(201).json({
            success: true,
            message: "User registered successfully",
            user: {
                id: user._id,
                name: user.name,
                email: user.email,
                role: user.role
            }
        });
    } catch (error) {
        if (error.code === 11000) {   // unique index on email
            return res.status(409).json({
                success: false,
                message: "This email is already registered"
            });
        }
        console.error("Signup error:", error);
        return res.status(500).json({ success: false, message: "Internal server error" });
    }
}

const signIn = async (req, res) => {
    try {
        const { email, password } = req.body || {};
        if (!email || !password) {
            return res.status(400).json({
                success: false,
                message: "Please enter correct email and password"
            });
        }
        if (typeof email !== "string" || typeof password !== "string") {
            return res.status(400).json({ success: false, message: "Invalid email or password format" });
        }
        if (Buffer.byteLength(password, "utf8") > PASSWORD_MAX_BYTES) {
            return res.status(401).json({
                success: false,
                message: "Invalid email or password"
            });
        }

        const normalizedEmail = email.toLowerCase().trim();

        const user = await User.findOne({
            email: normalizedEmail
        }).select("+password");

        if (!user || !user.password) {
            // Equalize timing to reduce user/provider enumeration side-channel
            await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
            return res.status(401).json({
                success: false,
                message: "Invalid email or password"
            });
        }
        const isMatch = await bcrypt.compare(
            password,
            user.password
        );
        if (!isMatch) {
            return res.status(401).json({
                success: false,
                message: "Invalid email or password"
            });
        }
        return sendTokenResponse(user, 200, res);
    } catch (error) {
        console.error("Signin error:", error);

        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
}

// GOOGLE SIGNIN
const googleSignIn = async (req, res) => {
    try {
        const { credential } = req.body

        if (!credential || typeof credential !== 'string') {
            return res.status(400).json({
                success: false,
                message: 'Google credential is required'
            })
        }

        // Verify Google ID token
        const ticket = await googleClient.verifyIdToken({
            idToken: credential,
            audience: process.env.GOOGLE_CLIENT_ID
        })

        const payload = ticket.getPayload()

        if (
            !payload ||
            !payload.sub ||
            !payload.email ||
            payload.email_verified !== true
        ) {
            return res.status(401).json({
                success: false,
                message: 'Google account verification failed'
            })
        }

        const googleId = payload.sub
        const normalizedEmail = payload.email.toLowerCase().trim()

        // First, find user by Google ID
        let user = await User.findOne({ googleId })

        // If not found, check whether this email already exists
        if (!user) {
            user = await User.findOne({
                email: normalizedEmail
            })

            if (user) {
                // Link verified Google account to existing user
                user.googleId = googleId
                await user.save()
            } else {
                // Create a new Google user
                user = await User.create({
                    name: payload.name || normalizedEmail.split('@')[0],
                    email: normalizedEmail,
                    googleId,
                    authProvider: 'google',
                    role: 'user'
                })
            }
        }

        // Use the same JWT and cookie system as normal signin
        return sendTokenResponse(user, 200, res)

    } catch (error) {
        console.error('Google signin error:', error)

        if (error.code === 11000) {
            return res.status(409).json({
                success: false,
                message: 'This Google account is already linked to another user'
            })
        }

        return res.status(401).json({
            success: false,
            message: 'Google authentication failed'
        })
    }
}

const logOut = async (req, res) => {
    return res
        .clearCookie("token", {
            httpOnly: true,
            secure: process.env.NODE_ENV === "production",
            sameSite: process.env.NODE_ENV === "production" ? "none" : "lax",
            path: "/"
        })
        .status(200)
        .json({
            success: true,
            message: "Logged out successfully"
        });
};


const getUserById = async (req, res) => {
    try {
        const { id } = req.params;

        // Check if ID is valid
        if (!mongoose.isValidObjectId(id)) {
            return res.status(400).json({
                success: false,
                message: "Invalid user ID"
            });
        }

        // Only return email address for the authenticated user's own profile
        const isSelf = req.user?._id?.toString() === id;
        const fields = isSelf ? "name email createdAt" : "name createdAt";
        const user = await User.findById(id)
        .select(fields)
        .lean();

        // Check if user exists
        if (!user) {
            return res.status(404).json({
                success: false,
                message: "User not found"
            });
        }

        return res.status(200).json({
            success: true,
            user
        });

    } catch (error) {
        console.error("Get user error:", error);

        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};

const changePassword = async (req, res) => {
    try {
        const { currentPassword, newPassword } = req.body || {};

        if (!currentPassword || !newPassword) {
            return res.status(400).json({
                success: false,
                message: "Current password and new password are required"
            });
        }

        if (typeof currentPassword !== "string" || typeof newPassword !== "string") {
            return res.status(400).json({
                success: false,
                message: "Invalid password format"
            });
        }

        const currentPasswordBytes = Buffer.byteLength(currentPassword, "utf8");
        const newPasswordBytes = Buffer.byteLength(newPassword, "utf8");

        if (currentPasswordBytes < PASSWORD_MIN_BYTES || currentPasswordBytes > PASSWORD_MAX_BYTES) {
            return res.status(400).json({
                success: false,
                message: "Current password must be between 8 and 72 bytes"
            });
        }

        if (newPasswordBytes < PASSWORD_MIN_BYTES || newPasswordBytes > PASSWORD_MAX_BYTES) {
            return res.status(400).json({
                success: false,
                message: "New password must be between 8 and 72 bytes"
            });
        }

        if (currentPassword === newPassword) {
            return res.status(400).json({
                success: false,
                message: "New password must be different from your current password"
            });
        }

        if (!PASSWORD_COMPLEXITY_REGEX.test(newPassword)) {
            return res.status(400).json({
                success: false,
                message: "New password must contain at least one uppercase letter, one lowercase letter, and one number"
            });
        }

        const user = await User.findById(req.user._id).select("+password");
        if (!user) {
            return res.status(404).json({
                success: false,
                message: "User not found"
            });
        }

        if (!user.password && user.authProvider === "google") {
            return res.status(400).json({
                success: false,
                message: "This account uses Google Sign-In and does not have a local password"
            });
        }

        if (!user.password) {
            return res.status(400).json({
                success: false,
                message: "Password cannot be changed for this account"
            });
        }

        const isMatch = await bcrypt.compare(currentPassword, user.password);
        if (!isMatch) {
            // Return 403 (not 401) so frontend auto-logout interceptors do not trigger
            return res.status(403).json({
                success: false,
                message: "Current password is incorrect"
            });
        }

        // User schema has no pre("save") hashing hook, so hash explicitly with cost factor 12
        const changedAt = new Date();
        user.password = await bcrypt.hash(newPassword, BCRYPT_SALT_ROUNDS);
        user.passwordChangedAt = changedAt;
        user.tokenVersion = (user.tokenVersion ?? 0) + 1;
        await user.save();

        // Fire-and-forget security alert email (never blocks or fails the HTTP response)
        sendPasswordChangedAlert({
            email: user.email,
            name: user.name,
            changedAt,
            ipAddress: req.ip,
            userAgent: req.get("user-agent")
        }).catch((err) => {
            console.error("Password changed email dispatch error:", err.message);
        });

        // Issue a fresh JWT cookie + token for the current session (other devices/old tokens stay invalidated)
        return sendTokenResponse(user, 200, res);
    } catch (error) {
        console.error("Change password error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};

const forgotPassword = async (req, res) => {
    const genericResponse = {
        success: true,
        message: "If an account with that email exists, a password reset link has been sent."
    };

    try {
        const { email } = req.body || {};

        if (!email || typeof email !== "string") {
            return res.status(400).json({
                success: false,
                message: "Please provide a valid email address"
            });
        }

        const normalizedEmail = email.trim().toLowerCase();
        if (!EMAIL_REGEX.test(normalizedEmail)) {
            return res.status(400).json({
                success: false,
                message: "Please provide a valid email address"
            });
        }

        const user = await User.findOne({ email: normalizedEmail }).select("+password");

        // Never leak whether the email exists or uses Google OAuth without a local password
        if (!user || (!user.password && user.authProvider === "google") || !user.password) {
            return res.status(200).json(genericResponse);
        }

        const frontendUrl = getFrontendBaseUrl();
        if (!frontendUrl) {
            console.error("Forgot password error: FRONTEND_URL / CLIENT_ORIGINS is not configured.");
            return res.status(200).json(genericResponse);
        }

        const rawToken = crypto.randomBytes(32).toString("hex");
        const hashedToken = crypto.createHash("sha256").update(rawToken).digest("hex");

        user.resetPasswordToken = hashedToken;
        user.resetPasswordExpires = new Date(Date.now() + RESET_TOKEN_TTL_MS);
        await user.save({ validateBeforeSave: false });

        const resetUrl = `${frontendUrl}/reset-password/${rawToken}`;

        try {
            await sendPasswordResetEmail({
                email: user.email,
                name: user.name,
                resetUrl
            });
        } catch (emailError) {
            // Roll back token fields if email delivery fails
            user.resetPasswordToken = undefined;
            user.resetPasswordExpires = undefined;
            await user.save({ validateBeforeSave: false });
            console.error("Forgot password email error:", emailError.message);
        }

        return res.status(200).json(genericResponse);
    } catch (error) {
        console.error("Forgot password error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};

const resetPassword = async (req, res) => {
    try {
        const rawToken = req.params.token;
        const { newPassword, confirmPassword } = req.body || {};

        if (!rawToken || typeof rawToken !== "string") {
            return res.status(400).json({
                success: false,
                message: "Reset link is invalid or has expired"
            });
        }

        if (!newPassword || !confirmPassword) {
            return res.status(400).json({
                success: false,
                message: "New password and confirm password are required"
            });
        }

        if (typeof newPassword !== "string" || typeof confirmPassword !== "string") {
            return res.status(400).json({
                success: false,
                message: "Invalid password format"
            });
        }

        if (newPassword !== confirmPassword) {
            return res.status(400).json({
                success: false,
                message: "Passwords do not match"
            });
        }

        const newPasswordBytes = Buffer.byteLength(newPassword, "utf8");
        if (newPasswordBytes < PASSWORD_MIN_BYTES || newPasswordBytes > PASSWORD_MAX_BYTES) {
            return res.status(400).json({
                success: false,
                message: "New password must be between 8 and 72 bytes"
            });
        }

        if (!PASSWORD_COMPLEXITY_REGEX.test(newPassword)) {
            return res.status(400).json({
                success: false,
                message: "New password must contain at least one uppercase letter, one lowercase letter, and one number"
            });
        }

        const hashedToken = crypto.createHash("sha256").update(rawToken).digest("hex");

        const user = await User.findOne({
            resetPasswordToken: hashedToken,
            resetPasswordExpires: { $gt: Date.now() }
        }).select("+password +resetPasswordToken +resetPasswordExpires");

        if (!user) {
            return res.status(400).json({
                success: false,
                message: "Reset link is invalid or has expired"
            });
        }

        // User schema has no pre("save") hashing hook, so hash explicitly with cost factor 12
        const changedAt = new Date();
        user.password = await bcrypt.hash(newPassword, BCRYPT_SALT_ROUNDS);
        user.passwordChangedAt = changedAt;
        user.tokenVersion = (user.tokenVersion ?? 0) + 1;
        user.resetPasswordToken = undefined;
        user.resetPasswordExpires = undefined;
        await user.save();

        // Fire-and-forget security confirmation email
        sendPasswordChangedAlert({
            email: user.email,
            name: user.name,
            changedAt,
            ipAddress: req.ip,
            userAgent: req.get("user-agent")
        }).catch((err) => {
            console.error("Password reset confirmation email error:", err.message);
        });

        return res.status(200).json({
            success: true,
            message: "Password reset successful. Please log in with your new password."
        });
    } catch (error) {
        console.error("Reset password error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};

module.exports = {
    signUp,
    signIn,
    googleSignIn,
    logOut,
    getUserById,
    changePassword,
    forgotPassword,
    resetPassword
}

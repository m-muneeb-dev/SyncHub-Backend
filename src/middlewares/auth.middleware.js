const jwt = require("jsonwebtoken");
const User = require("../models/user.model");

const extractToken = (req) => {
    // 1. Cookie (browser frontend)
    if (req.cookies?.token) return req.cookies.token;

    // 2. Authorization: Bearer <token> (Postman, mobile)
    const header = req.headers.authorization;
    if (typeof header === "string" && header.startsWith("Bearer ")) {
        return header.slice(7).trim();
    }
    return null;
};

const verifyJwtAndLoadUser = async (token) => {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    // Make sure the user still exists (deleted accounts can't use old tokens)
    const user = await User.findById(decoded.id)
        .select("_id name email role passwordChangedAt tokenVersion")
        .lean();

    if (!user) {
        return null;
    }

    // Reject tokens issued before the user's last password change
    if (user.passwordChangedAt) {
        const changedAtSeconds = Math.floor(user.passwordChangedAt.getTime() / 1000);
        if (typeof decoded.iat !== "number" || decoded.iat < changedAtSeconds) {
            const err = new Error("Password was recently changed. Please sign in again.");
            err.code = "TOKEN_INVALIDATED";
            throw err;
        }
    }

    // Reject tokens with a stale tokenVersion (closes same-second iat window)
    if (
        typeof decoded.tokenVersion === "number" &&
        decoded.tokenVersion !== (user.tokenVersion ?? 0)
    ) {
        const err = new Error("Session invalidated. Please sign in again.");
        err.code = "TOKEN_INVALIDATED";
        throw err;
    }

    return {
        _id: user._id,
        name: user.name,
        email: user.email,
        role: user.role
    };
};

const verifyToken = async (req, res, next) => {
    try {
        const token = extractToken(req);

        if (!token) {
            return res.status(401).json({
                success: false,
                message: "Not authenticated. Please sign in."
            });
        }

        const user = await verifyJwtAndLoadUser(token);
        if (!user) {
            return res.status(401).json({
                success: false,
                message: "User no longer exists"
            });
        }

        req.user = user;
        next();
    } catch (error) {
        if (error.code === "TOKEN_INVALIDATED") {
            return res.status(401).json({ success: false, message: error.message });
        }
        if (error.name === "TokenExpiredError") {
            return res.status(401).json({ success: false, message: "Session expired. Please sign in again." });
        }
        if (error.name === "JsonWebTokenError") {
            return res.status(401).json({ success: false, message: "Invalid token" });
        }
        console.error("verifyToken error:", error);
        return res.status(500).json({ success: false, message: "Internal server error" });
    }
};

verifyToken.verifyJwtAndLoadUser = verifyJwtAndLoadUser;
module.exports = verifyToken;
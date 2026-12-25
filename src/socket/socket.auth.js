const { verifyJwtAndLoadUser } = require("../middlewares/auth.middleware");

/**
 * Parse a raw HTTP Cookie header string into key-value pairs.
 */
const parseCookies = (cookieHeader) => {
    const cookies = {};
    if (!cookieHeader || typeof cookieHeader !== "string") return cookies;

    cookieHeader.split(";").forEach((part) => {
        const idx = part.indexOf("=");
        if (idx === -1) return;
        const key = part.slice(0, idx).trim();
        const val = part.slice(idx + 1).trim();
        if (key) {
            try {
                cookies[key] = decodeURIComponent(val);
            } catch {
                cookies[key] = val;
            }
        }
    });

    return cookies;
};

/**
 * Extract JWT from Socket.IO handshake:
 * 1. socket.handshake.auth.token (explicit token from client)
 * 2. httpOnly "token" cookie sent automatically by browser
 * 3. Authorization: Bearer <token> header (Postman / mobile clients)
 */
const extractSocketToken = (socket) => {
    const authToken = socket.handshake?.auth?.token;
    if (typeof authToken === "string" && authToken.trim()) {
        return authToken.startsWith("Bearer ")
            ? authToken.slice(7).trim()
            : authToken.trim();
    }

    const cookies = parseCookies(socket.handshake?.headers?.cookie);
    if (cookies.token) {
        return cookies.token;
    }

    const authHeader = socket.handshake?.headers?.authorization;
    if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
        return authHeader.slice(7).trim();
    }

    return null;
};

/**
 * Socket.IO handshake authentication middleware.
 * Rejects unauthenticated or deleted-user connections before "connection" fires.
 */
const socketAuthMiddleware = async (socket, next) => {
    try {
        const token = extractSocketToken(socket);
        if (!token) {
            return next(new Error("UNAUTHORIZED: Not authenticated. Please sign in."));
        }

        const user = await verifyJwtAndLoadUser(token);
        if (!user) {
            return next(new Error("UNAUTHORIZED: User no longer exists."));
        }

        socket.user = user;
        socket.userId = user._id.toString();
        return next();
    } catch (error) {
        if (error.code === "TOKEN_INVALIDATED") {
            return next(new Error(`UNAUTHORIZED: ${error.message}`));
        }
        if (error.name === "TokenExpiredError") {
            return next(new Error("UNAUTHORIZED: Session expired. Please sign in again."));
        }
        if (error.name === "JsonWebTokenError") {
            return next(new Error("UNAUTHORIZED: Invalid token."));
        }
        console.error("socketAuthMiddleware error:", error.message);
        return next(new Error("INTERNAL_ERROR: Authentication failed."));
    }
};

module.exports = {
    socketAuthMiddleware,
    extractSocketToken,
    parseCookies
};

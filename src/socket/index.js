const { Server } = require("socket.io");
const { socketAuthMiddleware } = require("./socket.auth");
const { registerSocketHandlers } = require("./socket.handlers");
const { setIO } = require("./socket.instance");

/**
 * Parse CLIENT_ORIGINS (supports single origin or comma-separated list).
 */
const parseAllowedOrigins = () => {
    const raw = process.env.CLIENT_ORIGINS;
    if (!raw) return false;
    const origins = raw
        .split(",")
        .map((origin) => origin.trim())
        .filter(Boolean);
    return origins.length === 1 ? origins[0] : origins;
};

/**
 * Initialize and attach Socket.IO to the existing Node HTTP server.
 */
const initSocket = (httpServer) => {
    const io = new Server(httpServer, {
        cors: {
            origin: parseAllowedOrigins(),
            credentials: true
        },
        connectionStateRecovery: {
            maxDisconnectionDuration: 2 * 60 * 1000,
            skipMiddlewares: false
        }
    });

    io.use(socketAuthMiddleware);

    io.on("connection", (socket) => {
        registerSocketHandlers(io, socket).catch((error) => {
            console.error("Failed to initialize socket handlers:", error.message);
            socket.disconnect(true);
        });
    });

    io.engine.on("connection_error", (err) => {
        console.error("Socket.IO engine connection error:", err.code, err.message);
    });

    setIO(io);
    return io;
};

module.exports = { initSocket, parseAllowedOrigins };

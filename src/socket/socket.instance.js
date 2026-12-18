let ioInstance = null;

/**
 * Store the initialized Socket.IO server instance.
 */
const setIO = (io) => {
    ioInstance = io;
};

/**
 * Retrieve the initialized Socket.IO server instance (or null if not started).
 */
const getIO = () => ioInstance;

/**
 * Safely emit an event to a specific user's personal room (`user:<userId>`).
 * No-ops gracefully if Socket.IO is not initialized (e.g., during unit tests).
 */
const emitToUser = (userId, event, payload) => {
    if (!ioInstance || !userId) return;
    try {
        ioInstance.to(`user:${userId.toString()}`).emit(event, payload);
    } catch (error) {
        console.error(`Socket emitToUser error (${event}):`, error.message);
    }
};

/**
 * Safely emit an event to multiple users' personal rooms without duplicates.
 */
const emitToUsers = (userIds, event, payload) => {
    if (!ioInstance || !Array.isArray(userIds) || userIds.length === 0) return;
    const uniqueIds = new Set(
        userIds.filter(Boolean).map((id) => id.toString())
    );
    uniqueIds.forEach((id) => emitToUser(id, event, payload));
};

/**
 * Safely emit an event to all authorized sockets currently viewing a task room (`task:<taskId>`).
 */
const emitToTask = (taskId, event, payload) => {
    if (!ioInstance || !taskId) return;
    try {
        ioInstance.to(`task:${taskId.toString()}`).emit(event, payload);
    } catch (error) {
        console.error(`Socket emitToTask error (${event}):`, error.message);
    }
};

/**
 * Force-remove all sockets of a specific user from a task room (e.g., when unshared).
 */
const evictUserFromTask = (userId, taskId) => {
    if (!ioInstance || !userId || !taskId) return;
    try {
        ioInstance.in(`user:${userId.toString()}`).socketsLeave(`task:${taskId.toString()}`);
    } catch (error) {
        console.error("Socket evictUserFromTask error:", error.message);
    }
};

/**
 * Force-remove all sockets from a task room (e.g., when a task is deleted).
 */
const evictAllFromTask = (taskId) => {
    if (!io || !taskId) return;
    try {
        io.in(`task:${taskId.toString()}`).socketsLeave(`task:${taskId.toString()}`);
    } catch (error) {
        console.error("Socket evictAllFromTask error:", error.message);
    }
};

module.exports = {
    setIO,
    getIO,
    emitToUser,
    emitToUsers,
    emitToTask,
    evictUserFromTask,
    evictAllFromTask
};

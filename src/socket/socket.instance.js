let ioInstance = null;

const setIO = (io) => {
    ioInstance = io;
};

const getIO = () => ioInstance;

const emitToUser = (userId, event, payload) => {
    if (!ioInstance || !userId) return;
    try {
        ioInstance.to(`user:${userId.toString()}`).emit(event, payload);
    } catch (error) {
        console.error(`Socket emitToUser error (${event}):`, error.message);
    }
};

const emitToUsers = (userIds, event, payload) => {
    if (!ioInstance || !Array.isArray(userIds) || userIds.length === 0) return;
    const uniqueIds = new Set(
        userIds.filter(Boolean).map((id) => id.toString())
    );
    uniqueIds.forEach((id) => emitToUser(id, event, payload));
};

const emitToTask = (taskId, event, payload) => {
    if (!ioInstance || !taskId) return;
    try {
        ioInstance.to(`task:${taskId.toString()}`).emit(event, payload);
    } catch (error) {
        console.error(`Socket emitToTask error (${event}):`, error.message);
    }
};

const evictUserFromTask = (userId, taskId) => {
    if (!ioInstance || !userId || !taskId) return;
    try {
        ioInstance.in(`user:${userId.toString()}`).socketsLeave(`task:${taskId.toString()}`);
    } catch (error) {
        console.error("Socket evictUserFromTask error:", error.message);
    }
};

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

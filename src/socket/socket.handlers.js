const mongoose = require("mongoose");
const Task = require("../models/task.model");
const SharedTask = require("../models/shared.task.model");

/**
 * Wrap async socket listeners so unhandled promise rejections never crash the server.
 */
const socketAsyncHandler = (fn) => async (...args) => {
    const maybeCallback = args[args.length - 1];
    try {
        await fn(...args);
    } catch (error) {
        console.error("Socket handler error:", error.message);
        if (typeof maybeCallback === "function") {
            maybeCallback({ ok: false, message: "Internal server error" });
        }
    }
};

const safeAck = (callback, response) => {
    if (typeof callback === "function") {
        callback(response);
    }
};

/**
 * Verify that `userId` is either the task owner or an authorized collaborator.
 */
const canAccessTask = async (userId, taskId) => {
    const [isOwner, isCollaborator] = await Promise.all([
        Task.exists({ _id: taskId, owner_id: userId }),
        SharedTask.exists({ task_id: taskId, collaborator: userId })
    ]);
    return Boolean(isOwner || isCollaborator);
};

/**
 * Register all Socket.IO event listeners for an authenticated client connection.
 */
const registerSocketHandlers = async (io, socket) => {
    const userId = socket.userId;

    // 1. Join personal room for private notifications & multi-tab sync
    await socket.join(`user:${userId}`);

    // 2. Join a task room (`task:<taskId>`) only if authorized
    socket.on(
        "task:join",
        socketAsyncHandler(async (payload, callback) => {
            const taskId = payload?.taskId;
            if (!taskId || !mongoose.Types.ObjectId.isValid(taskId)) {
                return safeAck(callback, { ok: false, message: "Invalid task ID" });
            }

            const allowed = await canAccessTask(userId, taskId);
            if (!allowed) {
                return safeAck(callback, {
                    ok: false,
                    message: "Not authorized to join this task room"
                });
            }

            await socket.join(`task:${taskId}`);
            return safeAck(callback, { ok: true, taskId });
        })
    );

    // 3. Leave a task room (`task:<taskId>`)
    socket.on(
        "task:leave",
        socketAsyncHandler(async (payload, callback) => {
            const taskId = payload?.taskId;
            if (!taskId || !mongoose.Types.ObjectId.isValid(taskId)) {
                return safeAck(callback, { ok: false, message: "Invalid task ID" });
            }

            await socket.leave(`task:${taskId}`);
            return safeAck(callback, { ok: true, taskId });
        })
    );

    socket.on("error", (error) => {
        console.error(`Socket error for user ${userId}:`, error.message);
    });
};

module.exports = {
    registerSocketHandlers,
    canAccessTask
};

const express = require('express')
const { rateLimit, ipKeyGenerator } = require('express-rate-limit')
const {
    signUp,
    signIn,
    googleSignIn,
    logOut,
    getUserById,
    changePassword,
    forgotPassword,
    resetPassword
} = require('../controllers/auth.controller')
const verifyToken = require('../middlewares/auth.middleware')

const router = express.Router()

const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => ipKeyGenerator(req.ip),
    message: {
        success: false,
        message: 'Too many sign-in attempts. Please try again after 15 minutes.'
    }
});

const signupLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 5,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => ipKeyGenerator(req.ip),
    message: {
        success: false,
        message: 'Too many account creation attempts. Please try again after 15 minutes.'
    }
});

const changePasswordLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 5,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => req.user?._id?.toString() || ipKeyGenerator(req.ip),
    message: {
        success: false,
        message: 'Too many password change attempts. Please try again after 15 minutes.'
    }
});

const forgotPasswordLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 5,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => ipKeyGenerator(req.ip),
    message: {
        success: false,
        message: 'Too many password reset requests. Please try again after 15 minutes.'
    }
});

const resetPasswordLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => ipKeyGenerator(req.ip),
    message: {
        success: false,
        message: 'Too many password reset attempts. Please try again after 15 minutes.'
    }
});

router.post('/signup', signupLimiter, signUp);
router.post('/login', loginLimiter, signIn);
router.post('/signin', loginLimiter, signIn);
router.post('/google', loginLimiter, googleSignIn)
router.post('/logout', logOut)
router.post('/signout', logOut)
router.post('/forgot-password', forgotPasswordLimiter, forgotPassword)
router.post('/reset-password/:token', resetPasswordLimiter, resetPassword)
router.patch('/change-password', verifyToken, changePasswordLimiter, changePassword)

router.get("/:id", verifyToken, getUserById);

module.exports = router;
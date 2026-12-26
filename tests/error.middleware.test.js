const { describe, it, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const { asyncHandler, errorHandler } = require("../src/middlewares/error.middleware");

function createMockRes() {
  const res = {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

describe("error.middleware", () => {
  const originalNodeEnv = process.env.NODE_ENV;

  afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv;
  });

  it("asyncHandler forwards rejected promises to next(err)", async () => {
    const boom = new Error("Async failure");
    let captured;
    const handler = asyncHandler(async () => {
      throw boom;
    });

    await new Promise((resolve) => {
      handler({}, {}, (err) => {
        captured = err;
        resolve();
      });
    });

    assert.equal(captured, boom);
  });

  it("errorHandler maps Mongoose CastError to 400", () => {
    process.env.NODE_ENV = "test";
    const res = createMockRes();
    errorHandler({ name: "CastError", path: "taskId" }, {}, res, () => {});

    assert.equal(res.statusCode, 400);
    assert.deepEqual(res.body, { success: false, message: "Invalid taskId" });
  });

  it("errorHandler maps duplicate key error (11000) to 409", () => {
    process.env.NODE_ENV = "test";
    const res = createMockRes();
    errorHandler({ code: 11000, keyValue: { email: "a@b.com" } }, {}, res, () => {});

    assert.equal(res.statusCode, 409);
    assert.deepEqual(res.body, {
      success: false,
      message: "This email is already registered",
    });
  });

  it("errorHandler maps JsonWebTokenError to 401", () => {
    process.env.NODE_ENV = "test";
    const res = createMockRes();
    errorHandler({ name: "JsonWebTokenError" }, {}, res, () => {});

    assert.equal(res.statusCode, 401);
    assert.deepEqual(res.body, { success: false, message: "Invalid token" });
  });

  it("errorHandler maps TokenExpiredError to 401", () => {
    process.env.NODE_ENV = "test";
    const res = createMockRes();
    errorHandler({ name: "TokenExpiredError" }, {}, res, () => {});

    assert.equal(res.statusCode, 401);
    assert.deepEqual(res.body, {
      success: false,
      message: "Session expired. Please sign in again.",
    });
  });

  it("errorHandler hides raw internal error messages on 500 in production", () => {
    process.env.NODE_ENV = "production";
    const res = createMockRes();
    errorHandler(new Error("Sensitive DB stack"), {}, res, () => {});

    assert.equal(res.statusCode, 500);
    assert.deepEqual(res.body, {
      success: false,
      message: "Internal server error",
    });
  });
});

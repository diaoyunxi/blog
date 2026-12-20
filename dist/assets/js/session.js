/* 浏览器端登录态：三个普通 cookie 直接读写，不再经 Worker 端点。
   口径不变：临时 cookie、不用 JWT、不存 KV/数据库、不写 localStorage。
   token 只存放在 cookie 中，由 gh-api.js 读取后直连 GitHub REST API。 */
(function () {
  var KEY = "blog_key", EMAIL = "blog_email", LOGIN = "blog_login", STATE = "blog_oauth_state";
  var SESSION_MAX_AGE = 60 * 60 * 8; // 8 小时
  var STATE_MAX_AGE = 600;           // state 10 分钟

  function base(age) { return "Path=/; Max-Age=" + age + "; Secure; SameSite=Lax"; }
  function read(name) {
    var parts = (document.cookie || "").split(";");
    for (var i = 0; i < parts.length; i++) {
      var s = parts[i].trim();
      if (s.indexOf(name + "=") === 0) {
        try { return decodeURIComponent(s.slice(name.length + 1)); }
        catch (e) { return s.slice(name.length + 1); }
      }
    }
    return "";
  }
  function write(name, value, age) {
    document.cookie = name + "=" + encodeURIComponent(value) + "; " + base(age);
  }
  function drop(name) { document.cookie = name + "=; " + base(0); }

  window.BlogSession = {
    // 替代原 /api/me：只读 cookie，零网络请求
    info: function () {
      var k = read(KEY), e = read(EMAIL);
      return { logged_in: !!(k && e), email: k ? e : null, login: read(LOGIN), token: k };
    },
    // 替代原 /api/token
    token: function () { return read(KEY); },
    // 替代原 POST /api/session
    set: function (token, email, login) {
      write(KEY, token, SESSION_MAX_AGE);
      write(EMAIL, email, SESSION_MAX_AGE);
      write(LOGIN, login || "", SESSION_MAX_AGE);
      drop(STATE);
    },
    // 替代原 GET /logout
    clear: function () { [KEY, EMAIL, LOGIN, STATE].forEach(drop); },
    // 替代原 GET /auth：前端生成 state、写普通 cookie、直接跳 GitHub 授权页
    beginOAuth: function (cfg, origin) {
      var b = new Uint8Array(16);
      crypto.getRandomValues(b);
      var state = Array.from(b, function (x) { return x.toString(16).padStart(2, "0"); }).join("");
      write(STATE, state, STATE_MAX_AGE);
      var q = new URLSearchParams({
        client_id: cfg.client_id || "",
        redirect_uri: origin + "/oauth",
        scope: cfg.oauth_scope || "user:email public_repo",
        state: state,
        allow_signup: "false",
      });
      return "https://github.com/login/oauth/authorize?" + q.toString();
    },
  };
})();

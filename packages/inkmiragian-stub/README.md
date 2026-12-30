# inkmiragian is now systemiragian

This package is deprecated. The SysteMirage local desk is published as
[`systemiragian`](https://github.com/sysci-labs/systemiragian). `inkmiragian` 0.5.0 is the last version of this name: it
depends on exactly `systemiragian` 0.5.0 and only forwards the `inkmiragian` command to it.

## Move to systemiragian

Both packages provide an `inkmiragian` command, so remove the old global package first:

```
npm uninstall -g inkmiragian
npm install -g systemiragian
```

With `npx`, use `npx systemiragian@latest`. In an MCP client, the command is `systemiragian` with the argument `mcp`; the
server key you registered may stay as it is.

`systemiragian` 0.x still reads the `INKMIRAGIAN_` environment variables, the `inkmiragian` configuration directory and
the `inkmiragian` keychain entries, so you stay signed in.

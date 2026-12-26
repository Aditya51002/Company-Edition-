# Package updates and locking

**Problem.** Server packages needed updating, and the AI service installed whatever versions were newest on the day.

**Options.**
- Mongoose: stay on 8 and force a newer database driver under it, or move to 9.
- Python: one lock for every system, or one for the system that runs the tests.

**Choice.**
- Safe updates, the Mongoose upgrade and the Python lock are separate commits, so each can be undone alone.
- Mongoose 9 passes no `next()` to `pre` hooks: a hook refuses by throwing. The company guard is tested in a production process against a real database, and against Mongoose's own list of query operations.
- `ai-service/requirements.lock` is for Python 3.12 on Linux x86_64 with the CPU build of torch. CI installs only from it, with `--require-hashes`. `requirements.txt` stays as the list of what we ask for.

**Trade-off.** Node.js 20.19 or newer is needed. Other systems install from `requirements.txt` and may get different versions. The install command must name the PyTorch index.

**Revisit when** the AI service is packaged for deployment, or developers use another system.

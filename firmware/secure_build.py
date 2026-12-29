"""Keep the unsigned security profile build-only, including in IDE tasks."""
Import("env")  # noqa: F821
from SCons.Script import COMMAND_LINE_TARGETS

if any(target not in ("buildprog", "checkprogsize", "size", "clean", "idedata")
       for target in COMMAND_LINE_TARGETS):
    print("Pixro secure profile is build-only. Upload and device operations are disabled.")
    env.Exit(1)


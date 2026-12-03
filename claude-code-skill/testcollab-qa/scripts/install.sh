#!/usr/bin/env bash
# The testcollab-qa skill moved to https://github.com/TCSoftInc/testcollab-agent-skills
# This script stays so that old install links work. It runs the installer of that repository.

set -euo pipefail

echo "The testcollab-qa skill moved to https://github.com/TCSoftInc/testcollab-agent-skills"
echo "Running the installer of that repository..."
curl -fsSL https://raw.githubusercontent.com/TCSoftInc/testcollab-agent-skills/main/install.sh | bash -s -- claude-code

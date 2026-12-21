#!/bin/bash
set -euo pipefail
umask 077

anytypeHelper 127.0.0.1:0 0.0.0.0:31008 &
margin-upload &
wait -n

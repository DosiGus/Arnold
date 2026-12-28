# The Connect IQ simulator for the scripts. Source it after env.sh, do not run it.
# The simulator sometimes stops answering, and monkeydo then waits for ever. Every call has a time limit here; a call
# that runs into it is ended, the simulator is started again and the call is repeated.
# Optional: ARNOLD_SIM_LIMIT, seconds for one test run (default 240; the longest one takes well under a minute).

SIM_LIMIT="${ARNOLD_SIM_LIMIT:-240}"
SIM_LANGUAGE_LIMIT=60
SIM_ATTEMPTS=3

simulator_running() { pgrep -f 'ConnectIQ.app/Contents/MacOS/simulator' >/dev/null; }

start_simulator() {
  simulator_running && return 0
  open -g -a "$CIQ_SDK_HOME/bin/ConnectIQ.app"
  for _ in $(seq 1 30); do simulator_running && break; sleep 1; done
  simulator_running || { echo "Simulator startet nicht." >&2; return 1; }
  sleep 8
}

restart_simulator() {
  pkill -f 'ConnectIQ.app/Contents/MacOS/simulator' 2>/dev/null || true
  for _ in $(seq 1 5); do simulator_running || break; sleep 1; done
  simulator_running && { pkill -9 -f 'ConnectIQ.app/Contents/MacOS/simulator' 2>/dev/null || true; sleep 1; }
  start_simulator
}

# A process and everything it started (monkeydo is a shell script around java).
kill_tree() {
  local child
  for child in $(pgrep -P "$1" 2>/dev/null || true); do kill_tree "$child"; done
  kill -9 "$1" 2>/dev/null || true
}

# Usage: run_limited <seconds> <output file> <command...>
# The status of the command, or 124 when it had to be ended (macOS has no timeout(1)).
run_limited() {
  local limit="$1" log="$2" pid end status=0
  shift 2
  "$@" >"$log" 2>&1 &
  pid=$!
  end=$((SECONDS + limit))
  while kill -0 "$pid" 2>/dev/null; do
    if ((SECONDS >= end)); then
      kill_tree "$pid"
      wait "$pid" 2>/dev/null || true
      return 124
    fi
    sleep 0.5
  done
  wait "$pid" || status=$?
  return "$status"
}

# Sets the simulator language; fails also when the simulator does not answer.
set_language() {
  run_limited "$SIM_LANGUAGE_LIMIT" "$BIN_DIR/sim-language.log" bash "$APP_DIR/scripts/sim-language.sh" "$@"
}

# Runs the unit tests of a build. Usage: run_tests <lang> <file.prg> <device>
# TEST_OUT holds the output and TEST_SUMMARY the line "PASSED (...)" or "FAILED (...)"; it is empty when there was no
# result after all attempts, which the caller counts as a failure. TEST_HUNG is 1 when the last attempt ran into the limit.
run_tests() {
  local lang="$1" prg="$2" device="$3" log="$BIN_DIR/last-run.log" attempt status
  TEST_OUT="" TEST_SUMMARY="" TEST_HUNG=0
  for attempt in $(seq 1 "$SIM_ATTEMPTS"); do
    if ((attempt > 1)); then
      sleep 3
      # The simulator hung or quit: a fresh one, in the language of this run. Without it the run would prove nothing.
      if ((TEST_HUNG)) || ! simulator_running || grep -q 'Unable to connect to simulator' <<<"$TEST_OUT"; then
        restart_simulator && set_language "$lang" "$prg" "$device" || continue
      fi
    fi
    status=0
    run_limited "$SIM_LIMIT" "$log" "$MONKEYDO" "$prg" "$device" -t || status=$?
    TEST_OUT="$(cat "$log")"
    if ((status == 124)); then
      TEST_HUNG=1
      echo "Zeitgrenze: $(basename "$prg") $lang nach $SIM_LIMIT s beendet (Versuch $attempt von $SIM_ATTEMPTS)" >&2
      continue
    fi
    TEST_HUNG=0
    TEST_SUMMARY="$(grep -E '^(PASSED|FAILED) \(' <<<"$TEST_OUT" || true)"
    [[ -n "$TEST_SUMMARY" ]] && return 0
  done
  # The next run gets a fresh simulator, not the one that hangs.
  if ((TEST_HUNG)); then
    restart_simulator && set_language "$lang" "$prg" "$device" || true
  fi
  return 0
}

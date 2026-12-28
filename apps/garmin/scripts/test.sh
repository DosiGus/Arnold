#!/usr/bin/env bash
# Builds the unit tests and runs them in the Connect IQ simulator on each target device. The memory tests (tests/memory)
# are a build of their own (monkey-memory.jungle) and run once per device, in English.
# The key test build (keytest-test.jungle) runs all unit tests once, on the first device, in English.
# Starts the simulator if it is not running. A run that hangs is ended and repeated (simulator.sh); one without a result
# after that is a failure, and two of them in a row end the whole script.
# No build here knows the real server (AuthConfig.mc).
# Usage: test.sh [device ...]   (default: all devices from manifest.xml)
# Languages: ARNOLD_SIM_LANGS="eng deu" (default, both); each device runs once per language.
# The simulator language is set with sim-language.sh and is back on English at the end.
set -euo pipefail
source "$(dirname "$0")/env.sh"
source "$(dirname "$0")/simulator.sh"

targets=("$@")
[[ ${#targets[@]} -eq 0 ]] && targets=("${DEVICES[@]}")

start_simulator

langs=(${ARNOLD_SIM_LANGS:-eng deu})
for lang in "${langs[@]}"; do
  [[ "$lang" == eng || "$lang" == deu ]] || { echo "Unbekannte Sprache '$lang' (eng oder deu)." >&2; exit 2; }
done

for device in "${targets[@]}"; do
  JUNGLE=monkey-test.jungle compile "$device" "$BIN_DIR/test-$device.prg" -t
  # The memory build: the app and only the memory tests (tests/memory), so the peak is not the peak of all tests.
  JUNGLE=monkey-memory.jungle compile "$device" "$BIN_DIR/memory-$device.prg" -t
  check_server test "$BIN_DIR/test-$device.prg"
  check_server test "$BIN_DIR/memory-$device.prg"
done
first="${targets[0]}"
JUNGLE=keytest-test.jungle compile "$first" "$BIN_DIR/keytest-$first.prg" -t
check_server test "$BIN_DIR/keytest-$first.prg"

reset_language() { set_language eng "$BIN_DIR/test-$first.prg" "$first" || true; }
trap reset_language EXIT

failed=0
runs=0
stuck=0
# One run and its line in the report. Usage: report <lang> <file.prg> <device> <name of the run>
report() {
  local peaks
  run_tests "$1" "$2" "$3"
  runs=$((runs + 1))
  if [[ "$TEST_SUMMARY" == PASSED* ]]; then
    stuck=0
    peaks="$(grep -E '(3 h|30 min): peak' <<<"$TEST_OUT" | sed -E 's/^DEBUG \([0-9:]+\): //' | tr '\n' ';' || true)"
    echo "ok  $3 $4  $TEST_SUMMARY${peaks:+  $peaks}"
    return 0
  fi
  failed=1
  echo "$TEST_OUT" >&2
  echo "FEHLER  $3 $4  ${TEST_SUMMARY:-keine Testergebnisse}" >&2
  if [[ -n "$TEST_SUMMARY" ]]; then
    stuck=0
    return 0
  fi
  stuck=$((stuck + 1))
  if ((stuck >= 2)); then
    echo "Abbruch: Der Simulator liefert keine Ergebnisse mehr." >&2
    exit 1
  fi
}

for lang in "${langs[@]}"; do
  set_language "$lang" "$BIN_DIR/test-$first.prg" "$first" \
    || { restart_simulator && set_language "$lang" "$BIN_DIR/test-$first.prg" "$first"; } \
    || { echo "FEHLER  Simulator-Sprache $lang nicht gesetzt" >&2; exit 1; }
  for device in "${targets[@]}"; do
    report "$lang" "$BIN_DIR/test-$device.prg" "$device" "$lang"
  done
  # Memory (3 h of a run, 30 min of mobility): once per device, in English (the language does not change the memory).
  if [[ "$lang" == eng ]]; then
    for device in "${targets[@]}"; do
      report "$lang" "$BIN_DIR/memory-$device.prg" "$device" memory
    done
    report "$lang" "$BIN_DIR/keytest-$first.prg" "$first" keytest
  fi
done
[[ $failed -eq 0 ]] || exit 1
echo "Tests erfolgreich: ${#targets[@]} Geräte, ${#langs[@]} Sprachen, $runs Läufe"

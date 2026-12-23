// `executor.scenario`: this spike's executor given a scripted world. The
// steps are performed in turn, each once every executor rests, and what
// happened is answered whole; judging it is the row's.
#pragma once

#include "corbits/testee/fixtures.hpp"

namespace corbits::testee {

// Runs a world, `{ clock, log, director, executors, steps, ... }`, and
// answers `{ results, log, calls, releases, inbox, order, problems }`.
Shown observe(const json::Shared& world);

}  // namespace corbits::testee

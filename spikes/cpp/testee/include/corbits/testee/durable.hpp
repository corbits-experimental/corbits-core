// The subjects of durable functions: a row's program, run by an interpreter
// that is itself a durable function, driven over a feed as an executor drives
// a run; and the reader that has no function.
#pragma once

#include "corbits/testee/fixtures.hpp"

namespace corbits::testee {

Shown durable_run(const json::Shared& given);
Shown durable_read(const json::Shared& given);
Shown durable_step_name(const json::Shared& given);

}  // namespace corbits::testee

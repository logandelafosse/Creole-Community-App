// Pin the time zone so date tests give the same result on any machine.
module.exports = async () => {
  process.env.TZ = 'America/Chicago';
};

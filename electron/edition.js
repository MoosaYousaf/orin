// Static build entry point. A private staging build can replace this module.
// Keep the require inside the function so a load failure can fall back to Free.
module.exports = () => require('./extensions/community');

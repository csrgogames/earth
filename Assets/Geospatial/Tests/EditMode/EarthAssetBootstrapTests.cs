// EARTH - archive extraction safety tests.
//
// The offline data archive is extracted into application-private storage on
// the first launch.  An entry whose path escapes the data root would let a
// tampered archive write anywhere the process can write, so
// EarthAssetBootstrap resolves and checks every entry path before anything
// is written.  These tests pin both directions of that check.

using NUnit.Framework;
using EARTH.Geospatial;

namespace EARTH.Geospatial.Tests
{
    public class EarthAssetBootstrapTests
    {
        [Test]
        public void ArchiveEntriesInsideTheDataRootAreAccepted()
        {
            string root = EarthAssetBootstrap.DataRoot;

            string[] entries =
            {
                "terrain/0/1/2.terrain",
                "terrain\\0\\1\\2.terrain",
                "imagery/tiles/level-3.jpg",
                "landcover/classes.png",
                "terrain/../terrain/0/1/2.terrain"
            };

            foreach (string entry in entries)
            {
                Assert.IsTrue(
                    EarthAssetBootstrap.TryResolveTargetPath(entry, out string target),
                    $"the archive entry '{entry}' was rejected");
                Assert.IsNotNull(target);
                Assert.IsTrue(
                    target.StartsWith(root, System.StringComparison.Ordinal),
                    $"the archive entry '{entry}' resolved outside the data root");
            }
        }

        [Test]
        public void ArchiveEntriesEscapingTheDataRootAreRejected()
        {
            string[] entries =
            {
                null,
                "",
                ".",
                "..",
                "../evil.txt",
                "..\\evil.txt",
                "terrain/../../evil.txt",
                "terrain/../..",
                "/etc/passwd",
                "\\server\\share\\evil.txt",
                "C:\\evil.txt",
                "C:/evil.txt"
            };

            foreach (string entry in entries)
            {
                Assert.IsFalse(
                    EarthAssetBootstrap.TryResolveTargetPath(entry, out string target),
                    $"the archive entry '{entry}' was accepted");
                Assert.IsNull(target);
            }
        }
    }
}

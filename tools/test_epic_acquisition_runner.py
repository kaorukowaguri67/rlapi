import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from epic_acquisition_runner import acquire

class AcquisitionRunnerTests(unittest.TestCase):
    def test_opt_in_required(self):
        with tempfile.TemporaryDirectory() as tmp:
            with patch.dict(os.environ,{},clear=True):
                with self.assertRaisesRegex(ValueError,"opt-in"):
                    acquire(Path(tmp)/"game")

    def test_isolated_runner_required(self):
        with tempfile.TemporaryDirectory() as tmp:
            with patch.dict(os.environ,{"ENABLE_AUTHORIZED_EPIC_ACQUISITION":"true"},clear=True):
                with self.assertRaisesRegex(ValueError,"isolated runner"):
                    acquire(Path(tmp)/"game")

    def test_nonempty_destination_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            dest=Path(tmp)/"game";dest.mkdir();(dest/"existing").touch()
            with patch.dict(os.environ,{"ENABLE_AUTHORIZED_EPIC_ACQUISITION":"true","CONFIRM_ISOLATED_EPIC_RUNNER":"true"}):
                with self.assertRaisesRegex(ValueError,"empty"):
                    acquire(dest)

    def test_verified_entitlement_required(self):
        with tempfile.TemporaryDirectory() as tmp:
            with patch.dict(os.environ,{"ENABLE_AUTHORIZED_EPIC_ACQUISITION":"true","CONFIRM_ISOLATED_EPIC_RUNNER":"true"}),patch("epic_acquisition_runner.shutil.disk_usage",return_value=Mock(free=100*1024**3)):
                with self.assertRaisesRegex(ValueError,"not verified"):
                    acquire(Path(tmp)/"game",entitlement=lambda:{"app_name":"Other","entitled":True})

    def test_command_never_promotes(self):
        with tempfile.TemporaryDirectory() as tmp:
            run=Mock(return_value=Mock(returncode=0))
            with patch.dict(os.environ,{"ENABLE_AUTHORIZED_EPIC_ACQUISITION":"true","CONFIRM_ISOLATED_EPIC_RUNNER":"true"}),patch("epic_acquisition_runner.shutil.disk_usage",return_value=Mock(free=100*1024**3)):
                result=acquire(Path(tmp)/"game",run=run,entitlement=lambda:{"app_name":"Sugar","entitled":True})
            self.assertFalse(result["artifact_verified"])
            self.assertFalse(result["production_promotion"])
            self.assertEqual(run.call_args.args[0][:3],["legendary","download","Sugar"])

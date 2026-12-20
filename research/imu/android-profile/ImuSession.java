package expo.modules.trainlcdimu;

import java.nio.file.Files;
import java.nio.file.Paths;
import java.nio.charset.StandardCharsets;
import java.util.Locale;

// Match the name and method signatures of the Expo object. Only the native
// methods are needed by this standalone runner, without React or an Activity.
public final class ImuSession {
  private native long create();
  private native String process(long handle, String input);
  private native void destroy(long handle);

  private static native void prepareHermes();
  private static native String runHermes(String input);
  private static native void releaseHermes();
  private static native double cpuMs(boolean threadOnly);

  private String runRust(String input) {
    long handle = create();
    try {
      return process(handle, input);
    } finally {
      destroy(handle);
    }
  }

  public static void main(String[] args) throws Exception {
    String dir = args[0];
    String engine = args[1];
    boolean js = engine.equals("typescript");
    if (!js && !engine.equals("rust")) throw new IllegalArgumentException(engine);
    String input = new String(Files.readAllBytes(Paths.get(dir, "input.json")), StandardCharsets.UTF_8);
    System.load(dir + "/libfbjni.so");
    System.load(dir + "/libprofile.so");
    if (js) prepareHermes();
    else System.load(dir + "/libtrainlcd_imu.so");
    ImuSession session = new ImuSession();
    try {
      // The first replay in each process warms up the runtime and models.
      for (int i = 0; i < 6; i++) {
        long start = System.nanoTime();
        double cpu = cpuMs(false);
        double thread = cpuMs(true);
        String output = js ? runHermes(input) : session.runRust(input);
        double threadElapsed = cpuMs(true) - thread;
        double cpuElapsed = cpuMs(false) - cpu;
        double elapsed = (System.nanoTime() - start) / 1e6;
        if (output == null) throw new IllegalStateException("Replay failed");
        System.out.printf(Locale.ROOT,
          "{\"engine\":\"%s\",\"iteration\":%d,\"wallMs\":%f,\"cpuMs\":%f,\"threadMs\":%f,\"profile\":%s}%n",
          engine, i, elapsed, cpuElapsed, threadElapsed, output);
      }
    } finally {
      if (js) releaseHermes();
    }
  }
}

Pod::Spec.new do |s|
  s.name = 'TrainLCDImu'
  s.version = '0.1.0'
  s.summary = 'TrainLCD IMU development comparison'
  s.author = 'TrainLCD'
  s.homepage = 'https://github.com/TrainLCD/MobileApp'
  s.license = { :type => 'MIT', :file => '../../../LICENSE' }
  s.source = { :git => 'https://github.com/TrainLCD/MobileApp.git' }
  s.platform = :ios, '16.4'
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.swift'
  if File.directory?(File.join(__dir__, 'TrainLCDImuCore.xcframework'))
    s.vendored_frameworks = 'TrainLCDImuCore.xcframework'
    s.pod_target_xcconfig = { 'SWIFT_ACTIVE_COMPILATION_CONDITIONS' => '$(inherited) TRAINLCD_IMU_RUST' }
  end
end

Pod::Spec.new do |s|
  s.name = 'TrainLCDImu'
  s.version = '0.1.0'
  s.summary = 'TrainLCD IMU and GPS engine'
  s.author = 'TrainLCD'
  s.homepage = 'https://github.com/TrainLCD/MobileApp'
  s.license = { :type => 'MIT', :file => '../../../LICENSE' }
  s.source = { :git => 'https://github.com/TrainLCD/MobileApp.git' }
  s.platform = :ios, '16.4'
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.dependency 'ExpoSensors'
  s.dependency 'NitroModules'
  s.source_files = '*.{swift,mm}'
  s.vendored_frameworks = 'TrainLCDImuCore.xcframework'
  install_modules_dependencies(s)
end
